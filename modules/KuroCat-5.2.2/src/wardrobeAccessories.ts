import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { KuroCatEngine3D } from './catEngine3d';
import type { KuroCatEngine } from './catEngine';
import type { Character3DAccessoryFit, Character3DAdapter } from './customCharacterTypes';
import {
  cloneWardrobeData,
  type AccessoryAnimKind,
  type AccessoryCatalogItem,
  type AccessoryLoadout,
  type AccessoryPackageSpec,
  type AccessorySlot,
  type AccessoryTabSlot,
  type AccessoryTransform,
  type CustomSlotAccessory,
  type CustomStickerConfig,
  type ProceduralShape,
} from './wardrobeTypes';

function traceRoundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.max(0, Math.min(r, Math.abs(w) * 0.5, Math.abs(h) * 0.5));
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

export const DEFAULT_ACCESSORY_TRANSFORM: Readonly<AccessoryTransform> = { x: 0, y: 0, scale: 1 };

export function getSlotTransform(loadout: AccessoryLoadout, slot: AccessoryTabSlot): AccessoryTransform {
  const raw = loadout.transforms?.[slot];
  if (!raw) return { x: 0, y: 0, scale: 1 };
  return {
    x: Number.isFinite(raw.x) ? Math.max(-1, Math.min(1, raw.x)) : 0,
    y: Number.isFinite(raw.y) ? Math.max(-1, Math.min(1, raw.y)) : 0,
    scale: Number.isFinite(raw.scale) ? Math.max(0.5, Math.min(1.8, raw.scale)) : 1,
  };
}

export function isDefaultTransform(t: AccessoryTransform): boolean {
  return Math.abs(t.x) < 0.005 && Math.abs(t.y) < 0.005 && Math.abs(t.scale - 1) < 0.005;
}

export function shouldUseNative2DHeadset(loadout: AccessoryLoadout, hasCustom2DParts = false): boolean {
  if (!loadout.headset) return false;
  if (loadout.customSlotAccessories?.headset?.dataUrl) return false;
  if (hasCustom2DParts) return false;
  return isDefaultTransform(getSlotTransform(loadout, 'headset'));
}

export const ACCESSORY_CATALOG: AccessoryCatalogItem[] = [
  // --- HeadTop Hats & Clips (9) ---
  {
    id: 'witch-hat',
    slot: 'headTop',
    name: '星夜小巫师帽',
    author: '星夜造物局',
    description: '微弯尖顶宽檐巫师帽 + 金色星带扣，支持自定义帽身与星带配色。',
    defaultColor: '#2d214a',
    defaultAccent: '#f5c842',
    recolorable: true,
    tags: ['帽子', '魔法', '3D立体'],
    adopts: 3420,
    emoji: '🧙',
  },
  {
    id: 'beret',
    slot: 'headTop',
    name: '法式奶油贝雷帽',
    author: '橘座画猫师',
    description: '斜戴软糯画家贝雷帽，配小啾啾与金色星星徽章，文艺范十足。',
    defaultColor: '#c44552',
    defaultAccent: '#f5d27a',
    recolorable: true,
    tags: ['帽子', '文艺', '日常'],
    adopts: 2980,
    emoji: '🎨',
  },
  {
    id: 'sprout',
    slot: 'headTop',
    name: '幸运小发芽',
    author: '谦一官方工坊',
    description: '双片立体嫩绿小叶子，随呼吸与敲键盘轻柔弹性晃动，元气拉满！',
    defaultColor: '#66cc52',
    defaultAccent: '#b4f06c',
    recolorable: true,
    tags: ['头饰', '动态', '可爱'],
    adopts: 4120,
    emoji: '🌱',
  },
  {
    id: 'halo',
    slot: 'headTop',
    dimensions: ['3d'],
    name: '浮空天使光环',
    author: '星夜造物局',
    description: '柔和悬浮在双耳上方的发光金色光环，带缓慢呼吸悬浮动效。',
    defaultColor: '#ffe066',
    defaultAccent: '#fff6c2',
    recolorable: true,
    tags: ['光环', '动态', '天使'],
    adopts: 3150,
    emoji: '😇',
  },
  {
    id: 'straw-hat',
    slot: 'headTop',
    name: '夏日海风草帽',
    author: '橘座画猫师',
    description: '经典宽檐太阳草帽配红色丝带蝴蝶结，海岛度假氛围瞬间拉满。',
    defaultColor: '#e9c87b',
    defaultAccent: '#d9483b',
    recolorable: true,
    tags: ['草帽', '夏日', '百搭'],
    adopts: 3680,
    emoji: '👒',
  },
  {
    id: 'fish-clip',
    slot: 'headTop',
    dimensions: ['2d'],
    name: '招财小鱼发卡',
    author: '阿狸铲屎官',
    description: '斜别在右耳旁的立体蓝金小鱼干发夹，不遮耳朵细节又超俏皮。',
    defaultColor: '#48b8e8',
    defaultAccent: '#ffe27a',
    recolorable: true,
    tags: ['发卡', '小鱼', '百搭'],
    adopts: 2190,
    emoji: '🐟',
  },
  {
    id: 'chef-hat',
    slot: 'headTop',
    name: '小主厨高帽',
    author: '灶台小猫',
    description: '蓬松云朵褶皱大厨高帽，搭配暹罗猫或橘猫简直是后厨干饭王。',
    defaultColor: '#f8f9fc',
    defaultAccent: '#e2e6f0',
    recolorable: true,
    tags: ['帽子', '趣味', '整活'],
    adopts: 1840,
    emoji: '👨‍🍳',
  },
  {
    id: 'bucket-hat',
    slot: 'headTop',
    name: '软萌奶酪渔夫帽',
    author: '奶油泡芙',
    description: '斜檐针织渔夫帽 + 撞色装饰边，低调又显脸圆。',
    defaultColor: '#f0d89c',
    defaultAccent: '#c45b47',
    recolorable: true,
    tags: ['帽子', '日常', '温暖'],
    adopts: 1920,
    emoji: '🧢',
  },

  // --- Face Accessories (4) ---
  {
    id: 'pixel-shades',
    slot: 'face',
    name: '大佬像素黑超墨镜',
    author: '摸鱼研究院',
    description: '经典 Deal With It 阶梯像素墨镜 + 斜向白高光，一秒化身键盘酷哥。',
    defaultColor: '#111218',
    defaultAccent: '#ffffff',
    recolorable: false,
    tags: ['墨镜', '像素', '整活'],
    adopts: 5490,
    emoji: '🕶️',
  },
  {
    id: 'round-glasses',
    slot: 'face',
    name: '学霸金丝圆框眼镜',
    author: '橘座画猫师',
    description: '纤细金丝圆框 + 半透反光镜片，程序员和论文党必备知性气质。',
    defaultColor: '#e6be5a',
    defaultAccent: '#9fdcff',
    recolorable: false,
    tags: ['眼镜', '文艺', '知性'],
    adopts: 3890,
    emoji: '👓',
  },
  {
    id: 'heart-blush',
    slot: 'face',
    dimensions: ['2d'],
    name: '星光爱心腮红贴',
    author: '星夜造物局',
    description: '双颊点缀可爱小桃心与星星贴纸，甜度超标。',
    defaultColor: '#ff7fa8',
    defaultAccent: '#ffe27a',
    recolorable: false,
    tags: ['脸贴', '甜美', '腮红'],
    adopts: 2310,
    emoji: '💖',
  },

  // --- Neck Accessories (2) ---
  {
    id: 'red-bowtie',
    slot: 'neck',
    name: '绅士丝绒蝴蝶领结',
    author: '星夜造物局',
    description: '立体双翼蝴蝶结配金属中心扣，自由换色适配各种毛色。',
    defaultColor: '#d93b48',
    defaultAccent: '#f5c842',
    recolorable: true,
    tags: ['领结', '优雅', '百搭'],
    adopts: 3260,
    emoji: '🎀',
  },
];

export function getAccessoryMeta(id: string | null | undefined): AccessoryCatalogItem | null {
  if (!id) return null;
  return ACCESSORY_CATALOG.find((x) => x.id === id) || null;
}

/** Exact same studio-lit shader used by KuroCat's official 3D headphones so hats look 100% native! */
function createStudioMat(
  hexColor: string,
  specStrength = 0.22,
  rimStrength = 0.22,
  rimHex = '#d5e4ff',
  emissiveBoost = 0,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uBase: { value: new THREE.Color(hexColor) },
      uRim: { value: new THREE.Color(rimHex) },
      uSpec: { value: specStrength },
      uRimAmt: { value: rimStrength },
      uEmit: { value: emissiveBoost },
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
      uniform float uEmit;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      void main() {
        vec3 N = normalize(vNormalV);
        vec3 V = normalize(vViewPos);
        vec3 L = normalize(vec3(-0.35, 0.72, 0.60));
        float ndl = dot(N, L);
        float wrap = clamp(ndl * 0.52 + 0.58, 0.26, 1.15);
        vec3 col = uBase * mix(0.64, 1.18, wrap);
        vec3 H = normalize(L + V);
        float spec = pow(max(dot(N, H), 0.0), 26.0) * uSpec;
        float fres = pow(1.0 - max(dot(N, V), 0.0), 2.4) * uRimAmt;
        col += vec3(spec) + uRim * fres + uBase * uEmit;
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

export function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if ((obj as THREE.Mesh).geometry) {
      (obj as THREE.Mesh).geometry.dispose();
    }
    const mat = (obj as THREE.Mesh).material;
    if (Array.isArray(mat)) {
      mat.forEach((m) => {
        if ((m as THREE.MeshBasicMaterial).map) (m as THREE.MeshBasicMaterial).map?.dispose();
        m.dispose();
      });
    } else if (mat) {
      if ((mat as THREE.MeshBasicMaterial).map) (mat as THREE.MeshBasicMaterial).map?.dispose();
      mat.dispose();
    }
  });
}

function disposeGroup(group: THREE.Group): void {
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    disposeObject3D(child);
  }
}

function clampNum(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstepNum(edge0: number, edge1: number, x: number): number {
  const t = clampNum((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function mixNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

const HEAD_CY_3D = 1.56;
const BODY_H_3D = 1.98;
const Z_SCALE_3D = 0.82;
const W_HEAD_3D = Math.pow(smoothstepNum(0.14, 1.75, HEAD_CY_3D), 1.45);
const S_HEAD_3D = smoothstepNum(0.18, BODY_H_3D, HEAD_CY_3D);

function buildHeadTopMeshGroup(
  id: string,
  color: string,
  accent: string,
): { group: THREE.Group; animKind?: 'halo' | 'sprout'; baseY?: number } {
  const g = new THREE.Group();
  const mainMat = createStudioMat(color, 0.18, 0.24);
  const accMat = createStudioMat(accent, 0.42, 0.28, '#fff4cc');
  let animKind: 'halo' | 'sprout' | undefined;
  let baseY: number | undefined;

  if (id === 'witch-hat') {
    g.position.set(0, 0.41, -0.01);
    g.rotation.set(-0.08, 0, -0.09);

    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.49, 0.54, 0.036, 30), mainMat);
    brim.scale.set(1.0, 1, 0.88);
    g.add(brim);

    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.245, 0.275, 0.075, 24), accMat);
    band.position.y = 0.05;
    g.add(band);

    const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.09, 0.035), createStudioMat('#ffe066', 0.6, 0.3));
    buckle.position.set(0, 0.055, 0.255);
    g.add(buckle);

    const cone1 = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.26, 0.34, 24), mainMat);
    cone1.position.y = 0.23;
    g.add(cone1);

    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.115, 0.28, 20), mainMat);
    tip.position.set(0.08, 0.48, -0.03);
    tip.rotation.z = -0.52;
    tip.rotation.x = -0.14;
    g.add(tip);

    const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.042, 0), accMat);
    star.position.set(0.16, 0.58, -0.05);
    g.add(star);
  } else if (id === 'beret') {
    g.position.set(0.05, 0.43, -0.01);
    g.rotation.set(-0.05, 0, -0.22);

    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.37, 26, 18), mainMat);
    dome.scale.set(1.12, 0.46, 0.96);
    dome.position.y = 0.06;
    g.add(dome);

    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.27, 0.036, 10, 24), mainMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = -0.02;
    g.add(rim);

    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.026, 0.09, 10), mainMat);
    stem.position.set(0.02, 0.24, 0);
    stem.rotation.z = -0.25;
    g.add(stem);

    const pin = new THREE.Mesh(new THREE.SphereGeometry(0.038, 12, 10), accMat);
    pin.position.set(-0.22, 0.06, 0.27);
    g.add(pin);
  } else if (id === 'sprout') {
    g.position.set(0, 0.405, 0.02);

    const stemCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0.015, 0.11, 0.01),
      new THREE.Vector3(0, 0.21, 0),
    ]);
    const stem = new THREE.Mesh(new THREE.TubeGeometry(stemCurve, 12, 0.022, 8, false), mainMat);
    g.add(stem);

    for (const s of [-1, 1] as const) {
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 10), s > 0 ? accMat : mainMat);
      leaf.scale.set(1.25, 0.42, 0.72);
      leaf.position.set(s * 0.115, 0.235, 0.01);
      leaf.rotation.z = s * 0.42;
      leaf.rotation.y = -s * 0.2;
      g.add(leaf);
    }

    animKind = 'sprout';
    baseY = 0.405;
  } else if (id === 'halo') {
    g.position.set(0, 0.58, -0.01);
    const glowMat = createStudioMat(color, 0.55, 0.55, accent, 0.42);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.032, 14, 36), glowMat);
    ring.rotation.x = Math.PI / 2 - 0.12;
    g.add(ring);
    animKind = 'halo';
    baseY = 0.58;
  } else if (id === 'straw-hat') {
    g.position.set(0, 0.41, 0);
    g.rotation.set(-0.06, 0, -0.05);

    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.54, 0.58, 0.032, 32), mainMat);
    brim.scale.set(1.02, 1, 0.90);
    g.add(brim);

    const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.30, 0.19, 26), mainMat);
    crown.position.y = 0.105;
    g.add(crown);

    const domeTop = new THREE.Mesh(new THREE.SphereGeometry(0.25, 22, 12, 0, Math.PI * 2, 0, Math.PI / 2), mainMat);
    domeTop.scale.y = 0.35;
    domeTop.position.y = 0.195;
    g.add(domeTop);

    const ribbon = new THREE.Mesh(new THREE.CylinderGeometry(0.295, 0.308, 0.06, 26), accMat);
    ribbon.position.y = 0.048;
    g.add(ribbon);

    for (const s of [-1, 1] as const) {
      const wing = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 8), accMat);
      wing.scale.set(1.2, 0.65, 0.5);
      wing.position.set(0.27 + s * 0.05, 0.05, 0.18 - s * 0.03);
      wing.rotation.y = 0.9;
      g.add(wing);
    }
  } else if (id === 'fish-clip') {
    g.position.set(0.24, 0.37, 0.25);
    g.rotation.set(0.18, 0.38, -0.35);

    const body = new THREE.Mesh(new THREE.SphereGeometry(0.105, 16, 12), mainMat);
    body.scale.set(1.45, 0.82, 0.42);
    g.add(body);

    const tail = new THREE.Mesh(new THREE.ConeGeometry(0.078, 0.11, 4), accMat);
    tail.rotation.z = -Math.PI / 2;
    tail.scale.set(1, 1, 0.45);
    tail.position.set(0.16, 0, 0);
    g.add(tail);

    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.022, 10, 8), createStudioMat('#151720', 0.4, 0.2));
    eye.position.set(-0.075, 0.015, 0.042);
    g.add(eye);

    const fin = new THREE.Mesh(new THREE.SphereGeometry(0.048, 10, 8), accMat);
    fin.scale.set(1.1, 0.55, 0.35);
    fin.position.set(0.01, 0.08, 0);
    g.add(fin);
  } else if (id === 'chef-hat') {
    g.position.set(0, 0.415, 0);
    g.rotation.set(-0.05, 0, 0.04);

    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.23, 0.15, 24), mainMat);
    band.position.y = 0.07;
    g.add(band);

    const trim = new THREE.Mesh(new THREE.TorusGeometry(0.236, 0.018, 8, 24), accMat);
    trim.rotation.x = Math.PI / 2;
    trim.position.y = 0.015;
    g.add(trim);

    const puffPositions: Array<[number, number, number, number]> = [
      [0, 0.26, 0, 0.21],
      [-0.14, 0.22, 0.06, 0.15],
      [0.14, 0.22, 0.06, 0.15],
      [-0.11, 0.23, -0.10, 0.14],
      [0.11, 0.23, -0.10, 0.14],
    ];
    for (const [px, py, pz, pr] of puffPositions) {
      const puff = new THREE.Mesh(new THREE.SphereGeometry(pr, 16, 12), mainMat);
      puff.position.set(px, py, pz);
      g.add(puff);
    }
  } else if (id === 'bucket-hat') {
    g.position.set(0, 0.39, 0.01);
    g.rotation.set(-0.04, 0, -0.06);

    const top = new THREE.Mesh(new THREE.CylinderGeometry(0.29, 0.34, 0.20, 26), mainMat);
    top.position.y = 0.11;
    g.add(top);

    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.49, 0.12, 28, 1, true), mainMat);
    brim.material.side = THREE.DoubleSide;
    brim.position.y = -0.02;
    g.add(brim);

    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.335, 0.345, 0.045, 26), accMat);
    band.position.y = 0.03;
    g.add(band);
  }

  return { group: g, animKind, baseY };
}

function buildFaceMeshGroup(id: string, getSurfaceZ: (x: number, y: number) => number): THREE.Group {
  const g = new THREE.Group();
  const eyeY = 0.105;
  const zFront = getSurfaceZ(0, eyeY) + 0.055;

  if (id === 'pixel-shades') {
    const darkMat = createStudioMat('#141824', 0.48, 0.36, '#9eb5db');
    const glintMat = createStudioMat('#ffffff', 0.5, 0.2, '#ffffff', 0.25);

    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.056, 0.040), darkMat);
    bar.position.set(0, eyeY + 0.148, zFront + 0.012);
    g.add(bar);

    for (const s of [-1, 1] as const) {
      const cx = s * 0.228;
      const layers: Array<[number, number, number]> = [
        [0.36, 0.072, 0.092],
        [0.34, 0.072, 0.022],
        [0.29, 0.068, -0.044],
      ];
      for (const [w, h, dy] of layers) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.040), darkMat);
        m.position.set(cx, eyeY + dy, zFront + 0.012);
        g.add(m);
      }
      const gl1 = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.042, 0.044), glintMat);
      gl1.position.set(cx - 0.065, eyeY + 0.092, zFront + 0.016);
      const gl2 = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.042, 0.044), glintMat);
      gl2.position.set(cx - 0.015, eyeY + 0.038, zFront + 0.016);
      g.add(gl1, gl2);

      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.046, 0.46), darkMat);
      arm.position.set(s * 0.415, eyeY + 0.144, zFront - 0.21);
      g.add(arm);
    }
  } else if (id === 'round-glasses') {
    const goldMat = createStudioMat('#e8c15d', 0.72, 0.35, '#fff6cc');
    const lensMat = new THREE.MeshBasicMaterial({
      color: '#a8e4ff',
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    for (const s of [-1, 1] as const) {
      const cx = s * 0.228;
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.155, 0.014, 10, 28), goldMat);
      rim.position.set(cx, eyeY, zFront);
      g.add(rim);

      const lens = new THREE.Mesh(new THREE.CircleGeometry(0.148, 24), lensMat);
      lens.position.set(cx, eyeY, zFront - 0.003);
      g.add(lens);

      const temple = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.42, 8), goldMat);
      temple.rotation.x = Math.PI / 2;
      temple.position.set(s * 0.388, eyeY + 0.01, zFront - 0.21);
      g.add(temple);
    }

    const bridge = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.011, 8, 16, Math.PI), goldMat);
    bridge.position.set(0, eyeY + 0.005, zFront);
    g.add(bridge);
  } else if (id === 'heart-blush') {
    const pinkMat = createStudioMat('#ff7aa8', 0.35, 0.3, '#ffd6e6', 0.14);
    const starMat = createStudioMat('#ffe066', 0.5, 0.3, '#fff6cc', 0.2);
    const cheekY = -0.055;
    for (const s of [-1, 1] as const) {
      const cx = s * 0.31;
      const cz = getSurfaceZ(cx, cheekY) + 0.036;
      const pill = new THREE.Mesh(new THREE.SphereGeometry(0.048, 12, 10), pinkMat);
      pill.scale.set(1.25, 0.72, 0.35);
      pill.position.set(cx, cheekY, cz);
      pill.rotation.y = s * 0.45;
      g.add(pill);

      const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.028, 0), starMat);
      star.position.set(cx + s * 0.055, cheekY + 0.055, cz - 0.01);
      g.add(star);
    }
  }

  return g;
}

function buildNeckMeshGroup(id: string, color: string, accent: string, cr: number): THREE.Group {
  const g = new THREE.Group();
  const zScale = Z_SCALE_3D;

  const mainMat = createStudioMat(color, 0.24, 0.22);
  const accMat = createStudioMat(accent, 0.55, 0.3, '#fff4cc');

  if (id === 'red-bowtie') {
    const strapR = cr + 0.014;
    const strapPts: THREE.Vector3[] = [];
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      strapPts.push(
        new THREE.Vector3(
          Math.sin(a) * strapR,
          0.010 * (1 - Math.cos(a)),
          Math.cos(a) * strapR * zScale,
        ),
      );
    }
    const strap = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(strapPts, true), 40, 0.022, 8, true),
      mainMat,
    );
    g.add(strap);

    const bow = new THREE.Group();
    bow.position.set(0, -0.010, (cr + 0.036) * zScale);
    for (const s of [-1, 1] as const) {
      const wing = new THREE.Mesh(new THREE.ConeGeometry(0.090, 0.17, 14), mainMat);
      wing.rotation.z = (s * Math.PI) / 2;
      wing.scale.set(1.0, 1.0, 0.50);
      wing.position.set(s * 0.092, 0, 0);
      bow.add(wing);
    }
    const knot = new THREE.Mesh(new THREE.SphereGeometry(0.048, 12, 10), accMat);
    knot.scale.set(0.95, 1.05, 0.82);
    knot.position.z = 0.012;
    bow.add(knot);
    g.add(bow);
  }

  return g;
}

/** Matches KuroCatEngine3D's native sculpted neon gaming headset for standalone 3D thumbnails. */
function buildHeadsetMeshGroup(): THREE.Group {
  const g = new THREE.Group();
  const shellMat = createStudioMat('#2b3242', 0.34, 0.36, '#a0b8df');
  const padMat = createStudioMat('#414a5e', 0.14, 0.22, '#8da0bf');
  const metalMat = createStudioMat('#adb9ce', 0.62, 0.38, '#edf4ff');
  const boomMat = createStudioMat('#242a38', 0.24, 0.26, '#879ab8');
  const ledMat = new THREE.MeshBasicMaterial({ color: '#d4f53d' });
  const micLedMat = new THREE.MeshBasicMaterial({ color: '#52f7d4' });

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
  g.add(new THREE.Mesh(new THREE.TubeGeometry(archCurve, 28, 0.046, 10, false), shellMat));

  const padPts: THREE.Vector3[] = [];
  for (let i = 0; i <= 12; i++) {
    const u = mixNum(0.24, 0.76, i / 12);
    const p = archCurve.getPoint(u);
    padPts.push(new THREE.Vector3(p.x * 0.96, p.y - 0.036, p.z + 0.012));
  }
  g.add(
    new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(padPts, false, 'centripetal'), 16, 0.032, 8, false),
      padMat,
    ),
  );

  for (const s of [-1, 1] as const) {
    const sliderPts = [
      archCurve.getPoint(s < 0 ? 0.02 : 0.98),
      archCurve.getPoint(s < 0 ? 0.09 : 0.91),
      archCurve.getPoint(s < 0 ? 0.16 : 0.84),
    ];
    g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(sliderPts), 8, 0.052, 8, false), metalMat));

    const cup = new THREE.Group();
    cup.position.set(s * 0.652, 0.045, 0.012);
    cup.rotation.set(0, s * 0.08, -s * 0.10);

    const cushionGeo = new THREE.TorusGeometry(0.145, 0.058, 12, 20);
    cushionGeo.rotateY(Math.PI / 2);
    const cushion = new THREE.Mesh(cushionGeo, padMat);
    cushion.scale.set(0.95, 1.18, 0.94);
    cup.add(cushion);

    const shell = new THREE.Mesh(new THREE.SphereGeometry(0.185, 16, 12), shellMat);
    shell.position.set(s * 0.048, 0, 0);
    shell.scale.set(0.56, 1.12, 0.90);
    cup.add(shell);

    const rimGeo = new THREE.TorusGeometry(0.155, 0.022, 10, 20);
    rimGeo.rotateY(Math.PI / 2);
    const rim = new THREE.Mesh(rimGeo, metalMat);
    rim.position.set(s * 0.068, 0, 0);
    rim.scale.set(0.85, 1.12, 0.91);
    cup.add(rim);

    const capGeo = new THREE.CylinderGeometry(0.068, 0.078, 0.032, 14);
    capGeo.rotateZ(Math.PI / 2);
    const cap = new THREE.Mesh(capGeo, metalMat);
    cap.position.set(s * 0.132, 0, 0);
    cap.scale.set(1.0, 1.08, 0.92);
    cup.add(cap);

    const ledRingGeo = new THREE.TorusGeometry(0.112, 0.016, 8, 22);
    ledRingGeo.rotateY(Math.PI / 2);
    const ledRing = new THREE.Mesh(ledRingGeo, ledMat);
    ledRing.position.set(s * 0.138, 0, 0);
    ledRing.scale.set(1.0, 1.10, 0.92);
    cup.add(ledRing);

    const ledDot = new THREE.Mesh(new THREE.SphereGeometry(0.024, 10, 8), ledMat);
    ledDot.position.set(s * 0.150, 0, 0);
    ledDot.scale.set(0.45, 1.0, 1.0);
    cup.add(ledDot);

    const yoke = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.042, 0.09, 10), metalMat);
    yoke.position.set(s * 0.032, 0.195, -0.025);
    yoke.rotation.z = s * 0.16;
    cup.add(yoke);

    g.add(cup);
  }

  const micCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.64, -0.065, 0.075),
    new THREE.Vector3(-0.585, -0.148, 0.31),
    new THREE.Vector3(-0.415, -0.168, 0.495),
    new THREE.Vector3(-0.235, -0.132, 0.562),
  ]);
  g.add(new THREE.Mesh(new THREE.TubeGeometry(micCurve, 16, 0.017, 8, false), boomMat));

  const micJoint = new THREE.Mesh(new THREE.SphereGeometry(0.032, 10, 8), metalMat);
  micJoint.position.set(-0.645, -0.062, 0.072);
  g.add(micJoint);

  const micTip = new THREE.Mesh(new THREE.SphereGeometry(0.044, 12, 10), padMat);
  micTip.position.set(-0.222, -0.128, 0.568);
  micTip.rotation.set(0, -0.35, 0.22);
  micTip.scale.set(1.32, 0.88, 0.88);
  g.add(micTip);

  const micLed = new THREE.Mesh(new THREE.SphereGeometry(0.016, 8, 6), micLedMat);
  micLed.position.set(-0.172, -0.118, 0.588);
  g.add(micLed);

  return g;
}

function createAccPrimitiveGeometry(shape: ProceduralShape): THREE.BufferGeometry {
  switch (shape) {
    case 'sphere':
    case 'ellipsoid':
      return new THREE.SphereGeometry(1, 22, 16);
    case 'box':
      return new THREE.BoxGeometry(1, 1, 1);
    case 'roundedBox':
      return new RoundedBoxGeometry(1, 1, 1, 3, 0.16);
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

export function buildProceduralAccessoryMeshGroup(spec: AccessoryPackageSpec): THREE.Group {
  const g = new THREE.Group();
  const prims = spec.procedural3d?.primitives || [];
  const geoCache = new Map<ProceduralShape, THREE.BufferGeometry>();
  for (const p of prims) {
    let geo = geoCache.get(p.shape);
    if (!geo) {
      geo = createAccPrimitiveGeometry(p.shape);
      geoCache.set(p.shape, geo);
    }
    const rough = typeof p.roughness === 'number' ? p.roughness : 0.55;
    const specAmt = Math.max(0.08, Math.min(0.65, (1 - rough) * 0.72));
    const emitBoost = p.emissive ? 0.52 : 0.0;
    const mat = createStudioMat(p.color || '#f5c842', specAmt, 0.24, p.emissive || '#fff4d6', emitBoost);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(p.pos[0], p.pos[1], p.pos[2]);
    if (p.rot) mesh.rotation.set(p.rot[0], p.rot[1], p.rot[2]);
    mesh.scale.set(p.scale[0], p.scale[1], p.scale[2]);
    g.add(mesh);
  }
  return g;
}

export function createCommunityAccessory3DPreviewMesh(spec: AccessoryPackageSpec): THREE.Group {
  if (spec.mode === 'procedural_3d') {
    return buildProceduralAccessoryMeshGroup(spec);
  }
  return new THREE.Group();
}

function compactLoadoutSignature(lo: AccessoryLoadout): string {
  const customSig = lo.customSlotAccessories
    ? Object.entries(lo.customSlotAccessories)
        .map(([k, v]) => `${k}:${v?.id || ''}:${v?.dataUrl?.length || 0}`)
        .sort()
        .join(',')
    : '';
  const communitySig = lo.communitySlotAccessories
    ? Object.entries(lo.communitySlotAccessories)
        .map(([k, v]) => {
          const sp = v?.spec;
          if (!sp) return `${k}:none`;
          const payloadTag =
            sp.mode === 'procedural_3d'
              ? `p${sp.procedural3d?.primitives?.length || 0}`
              : sp.mode === 'sticker_2d'
                ? `s${sp.sticker?.dataUrl?.length || sp.sticker?.url?.length || 0}`
                : `g${sp.glb?.dataUrl?.length || sp.glb?.url?.length || 0}`;
          return `${k}:${v.id}:${sp.mode}:${sp.anim || ''}:${payloadTag}`;
        })
        .sort()
        .join(',')
    : '';
  const stickerSig = lo.customSticker
    ? `${lo.customSticker.x}:${lo.customSticker.y}:${lo.customSticker.scale}:${lo.customSticker.rotationDeg}:${lo.customSticker.dataUrl?.length || 0}`
    : '';
  return JSON.stringify({
    headTop: lo.headTop ?? null,
    headTopColor: lo.headTopColor ?? null,
    headTopAccent: lo.headTopAccent ?? null,
    face: lo.face ?? null,
    neck: lo.neck ?? null,
    neckColor: lo.neckColor ?? null,
    neckAccent: lo.neckAccent ?? null,
    headset: Boolean(lo.headset),
    transforms: lo.transforms ?? null,
    customMeta: lo.customSlotMeta ?? null,
    communityMeta: lo.communitySlotMeta ?? null,
    customSig,
    communitySig,
    stickerSig,
  });
}

/** Builds a standalone sculpted 3D mesh for Accessories Plaza 3D card thumbnails. */
export function createAccessory3DPreviewMesh(
  slot: 'headTop' | 'face' | 'neck' | 'headset',
  id: string,
  color?: string,
  accent?: string,
): THREE.Group {
  if (slot === 'headset' || id === 'headset') {
    return buildHeadsetMeshGroup();
  }
  const meta = getAccessoryMeta(id);
  const col = color || meta?.defaultColor || '#2d214a';
  const acc = accent || meta?.defaultAccent || '#f5c842';
  if (slot === 'headTop') {
    return buildHeadTopMeshGroup(id, col, acc).group;
  }
  if (slot === 'face') {
    return buildFaceMeshGroup(id, () => 0.49);
  }
  return buildNeckMeshGroup(id, col, acc, 0.56);
}

interface Engine3DInternals {
  scene?: THREE.Scene;
  headMount: THREE.Group;
  catRoot: THREE.Group;
  headsetGroup?: THREE.Group;
  activeCustomAdapter?: Character3DAdapter | null;
  surfaceZ?: (x: number, y: number) => number;
  radiusAtY?: (y: number) => number;
  collarY?: number;
  collarR?: number;
  bend?: { x: number; z: number; squash: number; bellySwell: number };
  headRot?: { pitch: number; yaw: number; roll: number };
}

/**
 * Mounts real sculpted Three.js 3D hats, facewear, neckwear, and custom stickers
 * directly onto KuroCatEngine3D's `headMount` and `catRoot`!
 */
export class AccessoryStage3D {
  private readonly engine: KuroCatEngine3D;
  private readonly headGroup = new THREE.Group();
  private readonly faceGroup = new THREE.Group();
  private readonly neckGroup = new THREE.Group();
  private readonly customHeadsetGroup = new THREE.Group();
  private readonly stickerGroup = new THREE.Group();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpVec = new THREE.Vector3();

  private animatedNodes: Array<{
    obj: THREE.Object3D;
    kind: 'halo' | 'sprout' | Exclude<AccessoryAnimKind, 'none'>;
    baseY: number;
  }> = [];
  private glbLoadSeq = 0;
  private phase = 0;
  private lastTs = 0;
  private currentLoadout: AccessoryLoadout = { headTop: null, face: null, neck: null };
  private lastAppliedSig = '';
  private prevSceneBeforeRender: THREE.Scene['onBeforeRender'] | null = null;
  private hookedScene: THREE.Scene | null = null;
  private usingCustomAdapter = false;
  private activeFit: Character3DAccessoryFit | null = null;

  constructor(engine: KuroCatEngine3D) {
    this.engine = engine;
    const raw = engine as unknown as Engine3DInternals;
    raw.headMount.add(this.headGroup);
    raw.headMount.add(this.faceGroup);
    raw.headMount.add(this.customHeadsetGroup);
    raw.headMount.add(this.stickerGroup);
    raw.catRoot.add(this.neckGroup);

    // Sync custom character mounts, neckGroup & native headset transform synchronously inside Three.js render()
    if (raw.scene) {
      const scene = raw.scene;
      this.hookedScene = scene;
      this.prevSceneBeforeRender = scene.onBeforeRender;
      const prev = this.prevSceneBeforeRender;
      scene.onBeforeRender = (...args) => {
        prev.apply(scene, args);
        this.syncCustomAdapterMount();
        this.stepAnim();
        this.syncNeckTransform();
        this.syncHeadsetTransform();
      };
    }
  }

  /**
   * Dynamically reparents `headGroup` & `faceGroup` between the standard cat `headMount`
   * and an active custom 3D character adapter's bone-attached mounts (e.g. Naiwa's `headTopMount` / `faceMount`).
   * Runs inside `scene.onBeforeRender` (O(1) pointer check) so async GLB finishes attach on the exact first frame.
   */
  private syncCustomAdapterMount(forceRebuild = false): boolean {
    const raw = this.engine as unknown as Engine3DInternals;
    const rawAdapter = raw.activeCustomAdapter ?? null;
    const adapter = rawAdapter && rawAdapter.isReady?.() !== false ? rawAdapter : null;
    const nextUsingCustom = Boolean(adapter);
    const nextFit = adapter?.getAccessoryFit?.() ?? null;

    const changed = nextUsingCustom !== this.usingCustomAdapter || nextFit !== this.activeFit;
    if (!changed && !forceRebuild) return false;

    this.usingCustomAdapter = nextUsingCustom;
    this.activeFit = nextFit;

    if (nextUsingCustom) {
      if (nextFit) {
        if (this.headGroup.parent !== nextFit.headTopMount) {
          nextFit.headTopMount.add(this.headGroup);
        }
        if (this.faceGroup.parent !== nextFit.faceMount) {
          nextFit.faceMount.add(this.faceGroup);
        }
      } else {
        // Custom character GLB still loading — detach so accessories never flash floating in mid-air
        this.headGroup.removeFromParent();
        this.faceGroup.removeFromParent();
      }
      this.neckGroup.visible = Boolean(nextFit?.allowedSlots.includes('neck'));
      this.customHeadsetGroup.visible = Boolean(nextFit?.allowedSlots.includes('headset'));
      this.stickerGroup.visible = false;
    } else {
      if (this.headGroup.parent !== raw.headMount) {
        raw.headMount.add(this.headGroup);
      }
      if (this.faceGroup.parent !== raw.headMount) {
        raw.headMount.add(this.faceGroup);
      }
      this.neckGroup.visible = true;
      this.customHeadsetGroup.visible = true;
      this.stickerGroup.visible = true;
    }

    if (changed && !forceRebuild) {
      this.rebuild();
    }
    return changed;
  }

  private getSurfaceZ(x: number, y: number): number {
    if (this.usingCustomAdapter) {
      return 0.49;
    }
    const raw = this.engine as unknown as Engine3DInternals;
    if (typeof raw.surfaceZ === 'function') {
      try {
        return raw.surfaceZ(x, y);
      } catch {
        // fallback below
      }
    }
    return 0.49;
  }

  private getCollarMetrics(): { y: number; r: number } {
    const raw = this.engine as unknown as Engine3DInternals;
    return {
      y: typeof raw.collarY === 'number' ? raw.collarY : 1.32,
      r: typeof raw.collarR === 'number' ? raw.collarR : 0.56,
    };
  }

  /**
   * Mirrors the exact GPU CAT_BODY vertex shader deformation at neck height so every 3D neck
   * accessory hugs the live neck surface tightly during mouse leaning, typing, petting,
   * kneading, scruff lifting, dizzy wobble, and skin contour changes.
   */
  public syncNeckTransform(): void {
    if (this.usingCustomAdapter || this.neckGroup.children.length === 0) return;
    const raw = this.engine as unknown as Engine3DInternals;
    const collarY = typeof raw.collarY === 'number' ? raw.collarY : 1.32;
    const baseR = typeof raw.collarR === 'number' ? raw.collarR : 0.56;

    const pitch = raw.headRot?.pitch ?? -0.04;
    const yaw = raw.headRot?.yaw ?? 0;
    const roll = raw.headRot?.roll ?? 0;
    const bx = raw.bend?.x ?? 0;
    const bz = raw.bend?.z ?? 0;
    const squash = raw.bend?.squash ?? 0;
    const bellySwell = raw.bend?.bellySwell ?? 0;

    // Gentle downward slide when head pitches forward so collar stays snugly in the neck crease
    const y0 = collarY - 0.16 * clampNum(pitch + 0.06, 0, 0.45);
    const headW = smoothstepNum(1.14, 1.44, y0);
    const sSpine = smoothstepNum(0.14, 1.75, y0);
    const wTorso = Math.pow(Math.max(0, sSpine), 1.45);
    const w = mixNum(wTorso, W_HEAD_3D, headW);
    const sw = smoothstepNum(0.18, BODY_H_3D, y0);
    const headSinkY = HEAD_CY_3D * (1 - squash * S_HEAD_3D);

    // Exact partial head rotation matching furShader3d.ts (Euler YXZ around HEAD_CY)
    const ax = pitch * headW;
    const ay = yaw * headW;
    const az = roll * headW;
    this.tmpEuler.set(ax, ay, az, 'YXZ');
    this.tmpVec.set(0, y0 - HEAD_CY_3D, 0).applyEuler(this.tmpEuler);

    const py = this.tmpVec.y + HEAD_CY_3D;
    const torsoY = py * (1 - squash * sw);
    const headRigidY = py - HEAD_CY_3D + headSinkY;
    const finalY = mixNum(torsoY, headRigidY, headW);

    this.neckGroup.position.set(this.tmpVec.x + bx * w, finalY, this.tmpVec.z + bz * w);

    // Blend spine shear tilt with partial head rotation
    const wPlus = Math.pow(Math.max(0, smoothstepNum(0.14, 1.75, y0 + 0.01)), 1.45);
    const wMinus = Math.pow(Math.max(0, smoothstepNum(0.14, 1.75, y0 - 0.01)), 1.45);
    const dw = (wPlus - wMinus) / 0.02;
    const tx = clampNum(Math.atan(bz * dw) * 0.45, -0.16, 0.16);
    const tz = clampNum(-Math.atan(bx * dw) * 0.45, -0.16, 0.16);
    const shearMix = 1 - headW * 0.5;
    this.neckGroup.rotation.set(ax + tx * shearMix, ay, az + tz * shearMix, 'YXZ');

    // Scale radially to match live skin contour radius & bellySwell at y0, plus user neck X/Y/scale transform!
    const liveR = typeof raw.radiusAtY === 'function' ? raw.radiusAtY(y0) : baseR;
    const swell = 1 + bellySwell * smoothstepNum(1.30, 0.65, y0) * smoothstepNum(0.0, 0.25, y0);
    const s = (liveR / Math.max(0.05, baseR)) * swell;
    const nt = getSlotTransform(this.currentLoadout, 'neck');
    this.neckGroup.position.x += nt.x * 0.30;
    this.neckGroup.position.y += nt.y * 0.28;
    this.neckGroup.scale.set(s * nt.scale, nt.scale, s * nt.scale);
    this.neckGroup.updateMatrixWorld(true);
  }

  private syncHeadsetTransform(): void {
    if (this.usingCustomAdapter) return;
    const raw = this.engine as unknown as Engine3DInternals;
    const hsGroup = raw.headsetGroup;
    if (!hsGroup || !hsGroup.visible) return;
    const t = getSlotTransform(this.currentLoadout, 'headset');
    if (isDefaultTransform(t)) return;
    hsGroup.position.x += t.x * 0.36;
    hsGroup.position.y += t.y * 0.36;
    hsGroup.scale.multiplyScalar(t.scale);
    hsGroup.updateMatrixWorld(true);
  }

  public apply(loadout: AccessoryLoadout): void {
    const mountChanged = this.syncCustomAdapterMount(true);
    const cm = this.getCollarMetrics();
    const faceZ = this.getSurfaceZ(0, 0.08);
    const nextSig = `${compactLoadoutSignature(loadout)}|${cm.y.toFixed(4)}:${cm.r.toFixed(4)}:${faceZ.toFixed(4)}`;
    if (nextSig === this.lastAppliedSig && !mountChanged) {
      return;
    }
    this.lastAppliedSig = nextSig;
    this.currentLoadout = cloneWardrobeData(loadout);
    this.rebuild();
  }

  public refreshFit(): void {
    this.lastAppliedSig = '';
    this.syncCustomAdapterMount(true);
    this.rebuild();
  }

  private applyGroupPivotTransform(
    group: THREE.Group,
    anchorX: number,
    anchorY: number,
    anchorZ: number,
    t: AccessoryTransform,
    dxScale: number,
    dyScale: number,
  ): void {
    const s = t.scale;
    group.position.set(
      anchorX * (1 - s) + t.x * dxScale,
      anchorY * (1 - s) + t.y * dyScale,
      anchorZ * (1 - s),
    );
    group.scale.setScalar(s);
  }

  private buildCustomSlotPlane(
    group: THREE.Group,
    acc: CustomSlotAccessory,
    anchorX: number,
    anchorY: number,
    anchorZ: number,
    baseHeight: number,
    renderOrder = 24,
  ): void {
    const img = new Image();
    img.onload = () => {
      if (this.currentLoadout.customSlotAccessories?.[acc.slot]?.dataUrl !== acc.dataUrl) return;
      disposeGroup(group);
      const tex = new THREE.Texture(img);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
      const aspect = img.width > 0 && img.height > 0 ? img.width / img.height : 1;
      const h = baseHeight;
      const w = h * aspect;
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        side: THREE.DoubleSide,
        depthTest: true,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
      mesh.position.set(anchorX, anchorY, anchorZ);
      mesh.renderOrder = renderOrder;
      group.add(mesh);
    };
    img.src = acc.dataUrl;
  }

  private buildCommunityAccessoryIntoGroup(
    group: THREE.Group,
    slot: AccessorySlot,
    spec: AccessoryPackageSpec,
    anchorX: number,
    anchorY: number,
    anchorZ: number,
    stickerBaseHeight: number,
    renderOrder = 25,
  ): void {
    if (spec.mode === 'procedural_3d') {
      const inner = buildProceduralAccessoryMeshGroup(spec);
      inner.position.set(anchorX, anchorY, anchorZ);
      group.add(inner);
      if (spec.anim && spec.anim !== 'none') {
        this.animatedNodes.push({ obj: inner, kind: spec.anim, baseY: anchorY });
      }
      return;
    }

    if (spec.mode === 'sticker_2d') {
      const src = spec.sticker?.dataUrl || spec.sticker?.url || '';
      if (!src) return;
      const seq = ++this.glbLoadSeq;
      const img = new Image();
      if (!/^data:/i.test(src)) img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (this.currentLoadout.communitySlotAccessories?.[slot]?.spec !== spec && seq !== this.glbLoadSeq) return;
        disposeGroup(group);
        const tex = new THREE.Texture(img);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.needsUpdate = true;
        const aspect = img.width > 0 && img.height > 0 ? img.width / img.height : 1;
        const scaleMult = typeof spec.sticker?.scale === 'number' && Number.isFinite(spec.sticker.scale)
          ? Math.max(0.3, Math.min(2.5, spec.sticker.scale))
          : 1;
        const h = stickerBaseHeight * scaleMult;
        const w = h * aspect;
        const mat = new THREE.MeshBasicMaterial({
          map: tex,
          transparent: true,
          side: THREE.DoubleSide,
          depthTest: true,
        });
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
        const ox = typeof spec.sticker?.offsetX === 'number' ? spec.sticker.offsetX : 0;
        const oy = typeof spec.sticker?.offsetY === 'number' ? spec.sticker.offsetY : 0;
        mesh.position.set(anchorX + ox, anchorY + oy, anchorZ);
        mesh.renderOrder = renderOrder;
        group.add(mesh);
        if (spec.anim && spec.anim !== 'none') {
          this.animatedNodes.push({ obj: mesh, kind: spec.anim, baseY: mesh.position.y });
        }
      };
      img.src = src;
      return;
    }

    if (spec.mode === 'glb_3d') {
      const src = spec.glb?.dataUrl || spec.glb?.url || '';
      if (!src) return;
      const seq = ++this.glbLoadSeq;
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      loader.load(
        src,
        (gltf) => {
          if (this.currentLoadout.communitySlotAccessories?.[slot]?.spec !== spec && seq !== this.glbLoadSeq) {
            disposeObject3D(gltf.scene);
            return;
          }
          disposeGroup(group);
          const model = gltf.scene;
          const box = new THREE.Box3().setFromObject(model);
          const size = box.getSize(new THREE.Vector3());
          const center = box.getCenter(new THREE.Vector3());
          const maxDim = Math.max(0.05, size.x, size.y, size.z);
          const targetSize = slot === 'headTop' ? 0.64 : slot === 'face' ? 0.66 : 0.48;
          const normScale = (targetSize / maxDim) * (spec.glb?.scale ?? 1.0);

          const pivot = new THREE.Group();
          model.position.set(-center.x, slot === 'headTop' ? -box.min.y : -center.y, -center.z);
          pivot.add(model);
          pivot.scale.setScalar(normScale);
          pivot.rotation.y = spec.glb?.facingYaw ?? 0;
          pivot.position.set(
            anchorX + (spec.glb?.offsetX ?? 0),
            anchorY + (spec.glb?.offsetY ?? 0),
            anchorZ + (spec.glb?.offsetZ ?? 0),
          );
          group.add(pivot);
          if (spec.anim && spec.anim !== 'none') {
            this.animatedNodes.push({ obj: pivot, kind: spec.anim, baseY: pivot.position.y });
          }
        },
        undefined,
        () => {
          // ignore network/parse errors gracefully
        },
      );
    }
  }

  private rebuild(): void {
    disposeGroup(this.headGroup);
    disposeGroup(this.faceGroup);
    disposeGroup(this.neckGroup);
    disposeGroup(this.customHeadsetGroup);
    disposeGroup(this.stickerGroup);
    this.headGroup.position.set(0, 0, 0);
    this.headGroup.scale.setScalar(1);
    this.faceGroup.position.set(0, 0, 0);
    this.faceGroup.scale.setScalar(1);
    this.customHeadsetGroup.position.set(0, 0, 0);
    this.customHeadsetGroup.scale.setScalar(1);
    this.animatedNodes = [];

    const lo = this.currentLoadout;
    const allowSlot = (slot: AccessoryTabSlot): boolean => {
      if (!this.usingCustomAdapter) return true;
      return Boolean(this.activeFit?.allowedSlots.includes(slot));
    };

    // 1) Gaming headset (either custom uploaded headset image OR native 3D headset)
    const customHeadset = lo.customSlotAccessories?.headset;
    if (!allowSlot('headset')) {
      this.engine.setHeadphones(false);
    } else if (customHeadset?.dataUrl) {
      this.engine.setHeadphones(false);
      const ht = getSlotTransform(lo, 'headset');
      this.applyGroupPivotTransform(this.customHeadsetGroup, 0, 0.24, 0.22, ht, 0.40, 0.38);
      this.buildCustomSlotPlane(this.customHeadsetGroup, customHeadset, 0, 0.24, 0.22, 0.62, 24);
    } else {
      this.engine.setHeadphones(Boolean(lo.headset));
    }

    // 2) HeadTop hat / clip (custom uploaded OR community Plaza accessory OR built-in 3D)
    if (allowSlot('headTop')) {
      const headT = getSlotTransform(lo, 'headTop');
      const customHead = lo.customSlotAccessories?.headTop;
      const communityHead = lo.communitySlotAccessories?.headTop;
      if (customHead?.dataUrl) {
        this.applyGroupPivotTransform(this.headGroup, 0, 0.48, 0.16, headT, 0.42, 0.42);
        this.buildCustomSlotPlane(this.headGroup, customHead, 0, 0.48, 0.16, 0.46, 25);
      } else if (communityHead?.spec) {
        const anchorY = communityHead.spec.mode === 'sticker_2d' ? 0.48 : 0.41;
        const anchorZ = communityHead.spec.mode === 'sticker_2d' ? 0.16 : 0;
        this.buildCommunityAccessoryIntoGroup(this.headGroup, 'headTop', communityHead.spec, 0, anchorY, anchorZ, 0.46, 25);
        this.applyGroupPivotTransform(this.headGroup, 0, anchorY, anchorZ, headT, 0.42, 0.42);
      } else if (lo.headTop) {
        const meta = getAccessoryMeta(lo.headTop);
        const col = lo.headTopColor || meta?.defaultColor || '#2d214a';
        const acc = lo.headTopAccent || meta?.defaultAccent || '#f5c842';
        this.buildHeadTop(lo.headTop, col, acc);
        this.applyGroupPivotTransform(this.headGroup, 0, 0.42, 0, headT, 0.42, 0.42);
      }
    }

    // 3) Facewear (custom uploaded OR community Plaza accessory OR built-in 3D)
    if (allowSlot('face')) {
      const faceT = getSlotTransform(lo, 'face');
      const customFace = lo.customSlotAccessories?.face;
      const communityFace = lo.communitySlotAccessories?.face;
      const zFront = this.getSurfaceZ(0, 0.08) + 0.065;
      if (customFace?.dataUrl) {
        this.applyGroupPivotTransform(this.faceGroup, 0, 0.08, zFront, faceT, 0.36, 0.34);
        this.buildCustomSlotPlane(this.faceGroup, customFace, 0, 0.08, zFront, 0.34, 25);
      } else if (communityFace?.spec) {
        this.buildCommunityAccessoryIntoGroup(this.faceGroup, 'face', communityFace.spec, 0, 0.08, zFront, 0.34, 25);
        this.applyGroupPivotTransform(this.faceGroup, 0, 0.08, zFront, faceT, 0.36, 0.34);
      } else if (lo.face) {
        this.buildFace(lo.face);
        this.applyGroupPivotTransform(this.faceGroup, 0, 0.08, zFront, faceT, 0.36, 0.34);
      }
    }

    // 4) Neckwear (custom uploaded OR community Plaza accessory OR built-in 3D, GPU-synced via syncNeckTransform)
    this.engine.setCollar('none');
    if (allowSlot('neck')) {
      const customNeck = lo.customSlotAccessories?.neck;
      const communityNeck = lo.communitySlotAccessories?.neck;
      if (customNeck?.dataUrl) {
        const { r: cr } = this.getCollarMetrics();
        this.buildCustomSlotPlane(this.neckGroup, customNeck, 0, -0.02, (cr + 0.06) * Z_SCALE_3D, 0.36, 24);
        this.syncNeckTransform();
      } else if (communityNeck?.spec) {
        const { r: cr } = this.getCollarMetrics();
        const neckZ = (cr + 0.045) * Z_SCALE_3D;
        this.buildCommunityAccessoryIntoGroup(this.neckGroup, 'neck', communityNeck.spec, 0, -0.015, neckZ, 0.36, 24);
        this.syncNeckTransform();
      } else if (lo.neck) {
        const meta = getAccessoryMeta(lo.neck);
        const col = lo.neckColor || meta?.defaultColor || '#d93b48';
        const acc = lo.neckAccent || meta?.defaultAccent || '#f5c842';
        this.buildNeck(lo.neck, col, acc);
        this.syncNeckTransform();
      }
    }

    // 5) Legacy Custom PNG sticker (backward-compatible, cat-only)
    if (!this.usingCustomAdapter && lo.customSticker?.dataUrl) {
      this.buildCustomSticker(lo.customSticker);
    }

    // Ensure freshly mounted/rebuilt groups have valid world matrices on this exact frame (no 1-frame origin flash!)
    this.headGroup.updateMatrixWorld(true);
    this.faceGroup.updateMatrixWorld(true);
  }

  private buildHeadTop(id: string, color: string, accent: string): void {
    const { group, animKind, baseY } = buildHeadTopMeshGroup(id, color, accent);
    if (animKind && typeof baseY === 'number') {
      this.animatedNodes.push({ obj: group, kind: animKind, baseY });
    }
    this.headGroup.add(group);
  }

  private buildFace(id: string): void {
    const g = buildFaceMeshGroup(id, (x, y) => this.getSurfaceZ(x, y));
    this.faceGroup.add(g);
  }

  private buildNeck(id: string, color: string, accent: string): void {
    const { r: cr } = this.getCollarMetrics();
    const g = buildNeckMeshGroup(id, color, accent, cr);
    this.neckGroup.add(g);
  }

  private buildCustomSticker(st: CustomStickerConfig): void {
    const img = new Image();
    img.onload = () => {
      if (this.currentLoadout.customSticker?.dataUrl !== st.dataUrl) return;
      disposeGroup(this.stickerGroup);
      const tex = new THREE.Texture(img);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
      const aspect = img.width > 0 && img.height > 0 ? img.width / img.height : 1;
      const h = st.scale;
      const w = h * aspect;
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        side: THREE.DoubleSide,
        depthTest: true,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
      const zBase = st.y > 0.36 ? 0.16 : this.getSurfaceZ(st.x, st.y) + 0.075;
      mesh.position.set(st.x, st.y, zBase);
      mesh.rotation.z = (st.rotationDeg * Math.PI) / 180;
      mesh.renderOrder = 25;
      this.stickerGroup.add(mesh);
    };
    img.src = st.dataUrl;
  }

  /**
   * Advances animated headwear (halo / sprout) synchronously during scene.onBeforeRender.
   * Zero background requestAnimationFrame loop — preserves KuroCat's 0-FPS idle sleep!
   */
  private stepAnim(): void {
    if (this.animatedNodes.length === 0) {
      this.lastTs = 0;
      return;
    }
    const ts = performance.now();
    const dt = this.lastTs ? Math.min(0.05, Math.max(0, (ts - this.lastTs) / 1000)) : 0.016;
    this.lastTs = ts;
    // Phase-accumulated animation (strictly no elapsed * dynamicFreq!)
    this.phase = (this.phase + dt * 2.6) % (Math.PI * 2);

    for (const item of this.animatedNodes) {
      if (item.kind === 'halo' || item.kind === 'float') {
        item.obj.position.y = item.baseY + Math.sin(this.phase) * 0.028;
      } else if (item.kind === 'sprout' || item.kind === 'sway') {
        item.obj.rotation.z = Math.sin(this.phase * 1.2) * 0.095;
      } else if (item.kind === 'spin') {
        item.obj.rotation.y = (item.obj.rotation.y + dt * 1.1) % (Math.PI * 2);
      }
    }
  }

  public dispose(): void {
    if (this.hookedScene && this.prevSceneBeforeRender) {
      this.hookedScene.onBeforeRender = this.prevSceneBeforeRender;
      this.hookedScene = null;
      this.prevSceneBeforeRender = null;
    }
    this.animatedNodes = [];
    this.lastAppliedSig = '';
    disposeGroup(this.headGroup);
    disposeGroup(this.faceGroup);
    disposeGroup(this.neckGroup);
    disposeGroup(this.customHeadsetGroup);
    disposeGroup(this.stickerGroup);
    this.headGroup.removeFromParent();
    this.faceGroup.removeFromParent();
    this.neckGroup.removeFromParent();
    this.customHeadsetGroup.removeFromParent();
    this.stickerGroup.removeFromParent();
  }
}

// =========================================================================
// 2D Canvas Vector & Sticker Overlay (for 2D Plaza Cards & 2D Studio Mode!)
// =========================================================================

const MAX_STICKER_IMG_CACHE = 24;
const stickerImgCache = new Map<string, HTMLImageElement>();

function getCachedImage(dataUrl: string): HTMLImageElement | null {
  let img = stickerImgCache.get(dataUrl);
  if (img) {
    // Refresh LRU order
    stickerImgCache.delete(dataUrl);
    stickerImgCache.set(dataUrl, img);
  } else {
    if (stickerImgCache.size >= MAX_STICKER_IMG_CACHE) {
      const oldestKey = stickerImgCache.keys().next().value;
      if (oldestKey !== undefined) stickerImgCache.delete(oldestKey);
    }
    img = new Image();
    img.src = dataUrl;
    stickerImgCache.set(dataUrl, img);
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}

function drawCustomImage2D(
  ctx: CanvasRenderingContext2D,
  dataUrl: string,
  cx: number,
  cy: number,
  baseHeight: number,
): void {
  const img = getCachedImage(dataUrl);
  if (!img) return;
  const aspect = img.naturalWidth > 0 && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1;
  const h = baseHeight;
  const w = h * aspect;
  ctx.drawImage(img, cx - w / 2, cy - h / 2, w, h);
}

function drawHeadset2D(ctx: CanvasRenderingContext2D, t: number): void {
  ctx.save();
  const pulse = 0.5 + 0.5 * Math.sin(t * 3.0);
  const ledCol = pulse > 0.5 ? '#d4f044' : '#52f7d4';
  // Headband arch
  ctx.strokeStyle = '#363e4f';
  ctx.lineWidth = 8.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, -10, 56, Math.PI * 1.08, Math.PI * 1.92);
  ctx.stroke();
  ctx.strokeStyle = '#5c667a';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(0, -12, 56, Math.PI * 1.15, Math.PI * 1.85);
  ctx.stroke();
  // Ear cups
  for (const s of [-1, 1] as const) {
    ctx.save();
    ctx.translate(s * 56, -2);
    ctx.fillStyle = '#242934';
    ctx.strokeStyle = '#12151e';
    ctx.lineWidth = 2;
    ctx.beginPath();
    traceRoundRectPath(ctx, -8, -19, 16, 38, 7);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = ledCol;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    traceRoundRectPath(ctx, -5, -13, 10, 26, 5);
    ctx.stroke();
    ctx.restore();
  }
  // Mic boom on left
  ctx.strokeStyle = '#232836';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(-54, 14);
  ctx.quadraticCurveTo(-48, 28, -28, 24);
  ctx.stroke();
  ctx.fillStyle = '#52f7d4';
  ctx.beginPath();
  ctx.arc(-26, 24, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export function drawAccessories2D(
  ctx: CanvasRenderingContext2D,
  engine: KuroCatEngine,
  loadout: AccessoryLoadout,
  timeSec: number,
  hasCustom2DParts = false,
  inCatSpace = false,
): void {
  const raw = engine as unknown as {
    getViewportTransform: () => { offsetX: number; offsetY: number; uniformScale: number };
    spinePoint: (t: number, breath: number) => { x: number; y: number };
    breathPhase: number;
    sleepAmount: number;
    headTilt: number;
    faceTurnX: number;
    squintAmount?: number;
    elapsed?: number;
    scruffAmount?: number;
    peekAmount: number;
    peekTransform: { tx: number; ty: number; rot: number; pivotX: number; pivotY: number };
    customSkin?: {
      contour?: {
        headWidth?: number;
        bodyChubbiness?: number;
        jawSquareness?: number;
        faceShape?: string;
      };
    } | null;
  };

  if (typeof raw.getViewportTransform !== 'function' || typeof raw.spinePoint !== 'function') return;
  const { offsetX, offsetY, uniformScale } = raw.getViewportTransform();
  const breath = Math.sin(raw.breathPhase || 0) * (1 + (raw.sleepAmount || 0) * 0.65);
  const squint = raw.squintAmount || 0;
  const purrShift = squint > 0.4 ? Math.sin((raw.elapsed || 0) * 22) * 0.45 * squint : 0;

  const head = raw.spinePoint(0.24, breath);
  const neck = raw.spinePoint(0.405, breath);
  const neckUpper = raw.spinePoint(0.30, breath);
  const neckLower = raw.spinePoint(0.54, breath);
  const spineTilt = Math.atan2(neckUpper.x - neckLower.x, Math.max(1, neckLower.y - neckUpper.y));
  const tilt = raw.headTilt || 0;
  const neckAngle = spineTilt * 0.72 + tilt * 0.28;
  const turnX = (raw.faceTurnX || 0) * 0.6;
  const peekP = Math.max(0, Math.min(1, raw.peekAmount || 0));

  // Match exact live neck half-width from catEngine's BODY_SLICES & contour deformation
  const scruffSlim = Math.min(1, raw.scruffAmount || 0) * 0.14;
  let neckMult = 1 - scruffSlim * 0.45;
  const contour = raw.customSkin?.contour;
  if (contour) {
    const hwScale = contour.headWidth ?? 1;
    const chubby = contour.bodyChubbiness ?? 1;
    const jawSq = contour.jawSquareness ?? 0;
    const isFox = contour.faceShape === 'fox';
    neckMult =
      (hwScale * 0.48 + chubby * 0.52) *
      (1 + jawSq * 0.08) *
      (isFox ? 0.9 : 1.0) *
      (1 - scruffSlim * 0.45);
  }
  const neckHw = clampNum(52.5 * neckMult, 40, 72);
  const neckTurnX = clampNum((raw.faceTurnX || 0) * 0.28, -11, 11);

  ctx.save();
  if (!inCatSpace) {
    ctx.translate(offsetX, offsetY);
    ctx.scale(uniformScale, uniformScale);

    if (peekP > 0.004 && raw.peekTransform) {
      const { tx, ty, rot, pivotX, pivotY } = raw.peekTransform;
      ctx.translate(pivotX + tx, pivotY + ty);
      ctx.rotate(rot);
      ctx.translate(-pivotX, -pivotY);
    }
  }

  // 1) Neckwear (snugly hugs the live neck crease, plus per-slot X/Y/scale transform!)
  const customNeck = loadout.customSlotAccessories?.neck;
  const communityNeckSpec = loadout.communitySlotAccessories?.neck?.spec;
  const communityNeckUrl =
    communityNeckSpec?.mode === 'sticker_2d'
      ? communityNeckSpec.sticker?.dataUrl || communityNeckSpec.sticker?.url || ''
      : '';
  if ((customNeck?.dataUrl || communityNeckUrl || loadout.neck) && peekP < 0.35) {
    const nt = getSlotTransform(loadout, 'neck');
    ctx.save();
    ctx.translate(neck.x + purrShift + nt.x * 46, neck.y - nt.y * 42);
    ctx.rotate(neckAngle);
    ctx.scale(nt.scale, nt.scale);
    if (customNeck?.dataUrl) {
      drawCustomImage2D(ctx, customNeck.dataUrl, neckTurnX * 0.4, 4, 54);
    } else if (communityNeckUrl) {
      const sMult = communityNeckSpec?.sticker?.scale ?? 1;
      const ox = (communityNeckSpec?.sticker?.offsetX ?? 0) * 60;
      const oy = -(communityNeckSpec?.sticker?.offsetY ?? 0) * 60;
      drawCustomImage2D(ctx, communityNeckUrl, neckTurnX * 0.4 + ox, 4 + oy, 54 * sMult);
    } else if (loadout.neck) {
      const meta = getAccessoryMeta(loadout.neck);
      const col = loadout.neckColor || meta?.defaultColor || '#d93b48';
      const acc = loadout.neckAccent || meta?.defaultAccent || '#f5c842';
      drawNeck2D(ctx, loadout.neck, col, acc, neckHw, neckTurnX);
    }
    ctx.restore();
  }

  // 2) Head-mounted accessories (headset + face + headTop + legacy customSticker)
  ctx.save();
  ctx.translate(head.x + purrShift + turnX * 0.35, head.y);
  ctx.rotate(tilt);

  const customHeadset = loadout.customSlotAccessories?.headset;
  if (customHeadset?.dataUrl) {
    const ht = getSlotTransform(loadout, 'headset');
    ctx.save();
    ctx.translate(ht.x * 54, -18 - ht.y * 54);
    ctx.scale(ht.scale, ht.scale);
    drawCustomImage2D(ctx, customHeadset.dataUrl, 0, 0, 96);
    ctx.restore();
  } else if (loadout.headset && !shouldUseNative2DHeadset(loadout, hasCustom2DParts)) {
    const ht = getSlotTransform(loadout, 'headset');
    ctx.save();
    ctx.translate(ht.x * 54, -ht.y * 54);
    ctx.scale(ht.scale, ht.scale);
    drawHeadset2D(ctx, timeSec);
    ctx.restore();
  }

  const customFace = loadout.customSlotAccessories?.face;
  const communityFaceSpec = loadout.communitySlotAccessories?.face?.spec;
  const communityFaceUrl =
    communityFaceSpec?.mode === 'sticker_2d'
      ? communityFaceSpec.sticker?.dataUrl || communityFaceSpec.sticker?.url || ''
      : '';
  if (customFace?.dataUrl) {
    const ft = getSlotTransform(loadout, 'face');
    ctx.save();
    ctx.translate(turnX * 0.5 + ft.x * 48, -ft.y * 44);
    ctx.scale(ft.scale, ft.scale);
    drawCustomImage2D(ctx, customFace.dataUrl, 0, 2, 46);
    ctx.restore();
  } else if (communityFaceUrl) {
    const ft = getSlotTransform(loadout, 'face');
    const sMult = communityFaceSpec?.sticker?.scale ?? 1;
    const ox = (communityFaceSpec?.sticker?.offsetX ?? 0) * 60;
    const oy = -(communityFaceSpec?.sticker?.offsetY ?? 0) * 60;
    ctx.save();
    ctx.translate(turnX * 0.5 + ft.x * 48, -ft.y * 44);
    ctx.scale(ft.scale, ft.scale);
    drawCustomImage2D(ctx, communityFaceUrl, ox, 2 + oy, 46 * sMult);
    ctx.restore();
  } else if (loadout.face) {
    const ft = getSlotTransform(loadout, 'face');
    ctx.save();
    ctx.translate(turnX * 0.5 + ft.x * 48, -ft.y * 44);
    ctx.scale(ft.scale, ft.scale);
    drawFace2D(ctx, loadout.face, 0);
    ctx.restore();
  }

  const customHeadTop = loadout.customSlotAccessories?.headTop;
  const communityHeadSpec = loadout.communitySlotAccessories?.headTop?.spec;
  const communityHeadUrl =
    communityHeadSpec?.mode === 'sticker_2d'
      ? communityHeadSpec.sticker?.dataUrl || communityHeadSpec.sticker?.url || ''
      : '';
  if (customHeadTop?.dataUrl) {
    const ht = getSlotTransform(loadout, 'headTop');
    ctx.save();
    ctx.translate(ht.x * 56, -54 - ht.y * 56);
    ctx.scale(ht.scale, ht.scale);
    drawCustomImage2D(ctx, customHeadTop.dataUrl, 0, 0, 68);
    ctx.restore();
  } else if (communityHeadUrl) {
    const ht = getSlotTransform(loadout, 'headTop');
    const sMult = communityHeadSpec?.sticker?.scale ?? 1;
    const ox = (communityHeadSpec?.sticker?.offsetX ?? 0) * 60;
    const oy = -(communityHeadSpec?.sticker?.offsetY ?? 0) * 60;
    ctx.save();
    ctx.translate(ht.x * 56, -54 - ht.y * 56);
    ctx.scale(ht.scale, ht.scale);
    drawCustomImage2D(ctx, communityHeadUrl, ox, oy, 68 * sMult);
    ctx.restore();
  } else if (loadout.headTop) {
    const ht = getSlotTransform(loadout, 'headTop');
    const meta = getAccessoryMeta(loadout.headTop);
    const col = loadout.headTopColor || meta?.defaultColor || '#2d214a';
    const acc = loadout.headTopAccent || meta?.defaultAccent || '#f5c842';
    ctx.save();
    ctx.translate(ht.x * 56, -48 - ht.y * 56);
    ctx.scale(ht.scale, ht.scale);
    ctx.translate(0, 48);
    drawHeadTop2D(ctx, loadout.headTop, col, acc, timeSec);
    ctx.restore();
  }

  if (loadout.customSticker?.dataUrl) {
    const img = getCachedImage(loadout.customSticker.dataUrl);
    if (img) {
      const st = loadout.customSticker;
      const px = st.x * 115;
      const py = -st.y * 110;
      const h = st.scale * 135;
      const w = h * (img.naturalWidth / img.naturalHeight);
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate((st.rotationDeg * Math.PI) / 180);
      ctx.drawImage(img, -w / 2, -h / 2, w, h);
      ctx.restore();
    }
  }

  ctx.restore();
  ctx.restore();
}

function drawHeadTop2D(
  ctx: CanvasRenderingContext2D,
  id: string,
  col: string,
  acc: string,
  t: number,
): void {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (id === 'witch-hat') {
    ctx.translate(0, -48);
    ctx.rotate(-0.08);
    ctx.fillStyle = col;
    ctx.strokeStyle = 'rgba(0,0,0,0.42)';
    ctx.lineWidth = 2;
    // Brim
    ctx.beginPath();
    ctx.ellipse(0, 2, 54, 11, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // Cone
    ctx.beginPath();
    ctx.moveTo(-27, 0);
    ctx.quadraticCurveTo(-8, -42, 16, -64);
    ctx.quadraticCurveTo(22, -32, 27, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // Band & Buckle
    ctx.fillStyle = acc;
    ctx.fillRect(-24, -10, 48, 8);
    ctx.strokeStyle = '#ffe58f';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(-7, -11, 14, 10);
  } else if (id === 'beret') {
    ctx.translate(6, -50);
    ctx.rotate(0.16);
    ctx.fillStyle = col;
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(0, 0, 42, 18, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, -17);
    ctx.lineTo(4, -26);
    ctx.strokeStyle = col;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.fillStyle = acc;
    ctx.beginPath();
    ctx.arc(-18, 2, 4.5, 0, Math.PI * 2);
    ctx.fill();
  } else if (id === 'sprout') {
    ctx.translate(0, -48);
    ctx.rotate(Math.sin(t * 2.8) * 0.1);
    ctx.strokeStyle = col;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(0, 4);
    ctx.quadraticCurveTo(3, -12, 0, -24);
    ctx.stroke();
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.ellipse(-13, -24, 13, 6.5, -0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = acc;
    ctx.beginPath();
    ctx.ellipse(13, -24, 13, 6.5, 0.4, 0, Math.PI * 2);
    ctx.fill();
  } else if (id === 'halo') {
    ctx.translate(0, -68 + Math.sin(t * 2.5) * 3.5);
    ctx.strokeStyle = col;
    ctx.lineWidth = 5.5;
    ctx.beginPath();
    ctx.ellipse(0, 0, 30, 8.5, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = acc;
    ctx.lineWidth = 2;
    ctx.stroke();
  } else if (id === 'straw-hat') {
    ctx.translate(0, -48);
    ctx.rotate(-0.04);
    ctx.fillStyle = col;
    ctx.strokeStyle = '#9c7834';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(0, 3, 56, 12, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 1, 29, Math.PI, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = acc;
    ctx.fillRect(-29, -6, 58, 7);
  } else if (id === 'fish-clip') {
    ctx.translate(30, -40);
    ctx.rotate(0.38);
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.ellipse(0, 0, 16, 9, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = acc;
    ctx.beginPath();
    ctx.moveTo(13, 0);
    ctx.lineTo(24, -8);
    ctx.lineTo(24, 8);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#14161f';
    ctx.beginPath();
    ctx.arc(-8, -1, 2.2, 0, Math.PI * 2);
    ctx.fill();
  } else if (id === 'chef-hat') {
    ctx.translate(0, -50);
    ctx.fillStyle = col;
    ctx.strokeStyle = 'rgba(0,0,0,0.22)';
    ctx.lineWidth = 2;
    for (const [px, py, pr] of [
      [-18, -18, 15],
      [18, -18, 15],
      [0, -25, 19],
    ] as const) {
      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.fillRect(-24, -14, 48, 17);
    ctx.strokeRect(-24, -14, 48, 17);
  } else if (id === 'bucket-hat') {
    ctx.translate(0, -47);
    ctx.fillStyle = col;
    ctx.strokeStyle = 'rgba(0,0,0,0.28)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-48, 8);
    ctx.lineTo(-32, -20);
    ctx.lineTo(32, -20);
    ctx.lineTo(48, 8);
    ctx.quadraticCurveTo(0, 14, -48, 8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = acc;
    ctx.fillRect(-35, -4, 70, 5);
  }

  ctx.restore();
}

function drawFace2D(ctx: CanvasRenderingContext2D, id: string, shiftX: number): void {
  ctx.save();
  ctx.translate(shiftX, 0);
  if (id === 'pixel-shades') {
    // 2D eyes center at y=-1 (radius ~14px -> y from -16 to +13)
    ctx.fillStyle = '#0f1118';
    ctx.strokeStyle = 'rgba(148, 168, 204, 0.55)';
    ctx.lineWidth = 1.4;
    ctx.fillRect(-46, -18, 92, 8);
    ctx.strokeRect(-46, -18, 92, 8);
    for (const s of [-1, 1]) {
      const cx = s * 23;
      ctx.fillStyle = '#0f1118';
      ctx.fillRect(cx - 18, -10, 36, 8);
      ctx.fillRect(cx - 14, -2, 28, 7);
      ctx.fillRect(cx - 10, 5, 20, 6);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(cx - 12, -10, 6, 5);
      ctx.fillRect(cx - 6, -4, 6, 5);
    }
  } else if (id === 'round-glasses') {
    ctx.strokeStyle = '#e8c15d';
    ctx.lineWidth = 2.6;
    ctx.fillStyle = 'rgba(168, 228, 255, 0.18)';
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(s * 24, -2, 16.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(-7.5, -2);
    ctx.quadraticCurveTo(0, -7, 7.5, -2);
    ctx.stroke();
  } else if (id === 'heart-blush') {
    for (const s of [-1, 1]) {
      ctx.fillStyle = 'rgba(255, 122, 168, 0.85)';
      ctx.beginPath();
      ctx.ellipse(s * 34, 12, 7.5, 4.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffe066';
      ctx.beginPath();
      ctx.arc(s * 41, 6, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawNeck2D(
  ctx: CanvasRenderingContext2D,
  id: string,
  col: string,
  acc: string,
  hw: number,
  turnX: number,
): void {
  const edgeX = hw - 1;
  if (id === 'red-bowtie') {
    // Snug curved collar band hugging the full neck width
    const ctrlX = turnX * 1.4;
    const midX = ctrlX * 0.5;
    ctx.strokeStyle = col;
    ctx.lineWidth = 4.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-edgeX, -5);
    ctx.quadraticCurveTo(ctrlX, 9, edgeX, -5);
    ctx.stroke();

    // Bowtie centered directly on the curved strap front
    ctx.save();
    ctx.translate(midX, 2.2);
    ctx.fillStyle = col;
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-19, -9.5);
    ctx.lineTo(-19, 9.5);
    ctx.closePath();
    ctx.moveTo(0, 0);
    ctx.lineTo(19, -9.5);
    ctx.lineTo(19, 9.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = acc;
    ctx.beginPath();
    ctx.arc(0, 0, 5.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

/** Crisp custom SVG preview icon for each accessory card in the Accessories Plaza */
export function renderAccessoryThumbSvg(item: AccessoryCatalogItem): string {
  const c = item.defaultColor;
  const a = item.defaultAccent;
  switch (item.id) {
    case 'witch-hat':
      return `<svg viewBox="0 0 100 100"><ellipse cx="50" cy="74" rx="40" ry="10" fill="${c}"/><path d="M26 72 Q42 30 64 14 Q68 42 74 72 Z" fill="${c}"/><rect x="29" y="61" width="42" height="9" rx="3" fill="${a}"/><rect x="44" y="60" width="12" height="11" rx="2" fill="none" stroke="#fff6cc" stroke-width="2.5"/></svg>`;
    case 'beret':
      return `<svg viewBox="0 0 100 100"><ellipse cx="52" cy="56" rx="36" ry="20" transform="rotate(-12 52 56)" fill="${c}"/><path d="M48 35 L53 23" stroke="${c}" stroke-width="5" stroke-linecap="round"/><circle cx="34" cy="58" r="5" fill="${a}"/></svg>`;
    case 'sprout':
      return `<svg viewBox="0 0 100 100"><path d="M50 82 Q54 56 50 38" stroke="${c}" stroke-width="6" fill="none" stroke-linecap="round"/><ellipse cx="32" cy="38" rx="19" ry="10" transform="rotate(-24 32 38)" fill="${c}"/><ellipse cx="68" cy="38" rx="19" ry="10" transform="rotate(24 68 38)" fill="${a}"/></svg>`;
    case 'halo':
      return `<svg viewBox="0 0 100 100"><ellipse cx="50" cy="50" rx="34" ry="12" fill="none" stroke="${c}" stroke-width="9"/><ellipse cx="50" cy="50" rx="34" ry="12" fill="none" stroke="${a}" stroke-width="3"/></svg>`;
    case 'straw-hat':
      return `<svg viewBox="0 0 100 100"><ellipse cx="50" cy="66" rx="42" ry="12" fill="${c}" stroke="#9c7834" stroke-width="2"/><path d="M24 64 A26 24 0 0 1 76 64 Z" fill="${c}" stroke="#9c7834" stroke-width="2"/><rect x="24" y="55" width="52" height="8" rx="3" fill="${a}"/></svg>`;
    case 'fish-clip':
      return `<svg viewBox="0 0 100 100"><ellipse cx="44" cy="50" rx="26" ry="16" fill="${c}"/><polygon points="66,50 86,34 86,66" fill="${a}"/><circle cx="31" cy="47" r="4" fill="#131620"/></svg>`;
    case 'chef-hat':
      return `<svg viewBox="0 0 100 100"><circle cx="32" cy="44" r="18" fill="${c}"/><circle cx="68" cy="44" r="18" fill="${c}"/><circle cx="50" cy="34" r="22" fill="${c}"/><rect x="24" y="52" width="52" height="24" rx="5" fill="${c}" stroke="${a}" stroke-width="2"/></svg>`;
    case 'bucket-hat':
      return `<svg viewBox="0 0 100 100"><path d="M14 70 L28 34 L72 34 L86 70 Q50 78 14 70 Z" fill="${c}"/><rect x="24" y="54" width="52" height="7" rx="3" fill="${a}"/></svg>`;
    case 'pixel-shades':
      return `<svg viewBox="0 0 100 100"><rect x="10" y="38" width="80" height="8" fill="${c}"/><rect x="14" y="46" width="32" height="10" fill="${c}"/><rect x="19" y="56" width="22" height="8" fill="${c}"/><rect x="54" y="46" width="32" height="10" fill="${c}"/><rect x="59" y="56" width="22" height="8" fill="${c}"/><rect x="20" y="46" width="7" height="6" fill="#fff"/><rect x="27" y="52" width="7" height="6" fill="#fff"/><rect x="60" y="46" width="7" height="6" fill="#fff"/><rect x="67" y="52" width="7" height="6" fill="#fff"/></svg>`;
    case 'round-glasses':
      return `<svg viewBox="0 0 100 100"><circle cx="30" cy="52" r="18" fill="rgba(168,228,255,0.22)" stroke="${c}" stroke-width="4"/><circle cx="70" cy="52" r="18" fill="rgba(168,228,255,0.22)" stroke="${c}" stroke-width="4"/><path d="M48 52 Q50 45 52 52" fill="none" stroke="${c}" stroke-width="4"/></svg>`;
    case 'heart-blush':
      return `<svg viewBox="0 0 100 100"><ellipse cx="30" cy="58" rx="14" ry="9" fill="${c}"/><ellipse cx="70" cy="58" rx="14" ry="9" fill="${c}"/><polygon points="50,24 54,36 66,40 54,44 50,56 46,44 34,40 46,36" fill="${a}"/></svg>`;
    case 'red-bowtie':
      return `<svg viewBox="0 0 100 100"><polygon points="50,50 18,30 18,70" fill="${c}"/><polygon points="50,50 82,30 82,70" fill="${c}"/><circle cx="50" cy="50" r="10" fill="${a}"/></svg>`;
    default:
      return `<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="24" fill="${c}"/></svg>`;
  }
}

/** Validate magic bytes (PNG/JPEG/WebP only — strictly rejects SVG!) and re-encode via Canvas */
export async function validateRasterImageFile(file: File): Promise<void> {
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('图片大小不能超过 5 MB');
  }
  const lower = (file.name || '').toLowerCase();
  if (lower.endsWith('.svg') || file.type === 'image/svg+xml') {
    throw new Error('出于安全限制，不支持上传 SVG，请使用 PNG / WebP / JPG');
  }
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const isPng =
    header.length >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47;
  const isJpeg = header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
  const isWebp =
    header.length >= 12 &&
    header[0] === 0x52 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x46 &&
    header[8] === 0x57 &&
    header[9] === 0x45 &&
    header[10] === 0x42 &&
    header[11] === 0x50;
  if (!isPng && !isJpeg && !isWebp) {
    throw new Error('仅支持 PNG / WebP / JPEG 图片格式');
  }
}

/** Auto-crop & optional white-background removal for user uploaded PNG/JPG/WebP accessories */
export async function processUploadedSticker(file: File, removeWhite: boolean): Promise<string> {
  await validateRasterImageFile(file);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('无法解析该图片'));
      img.onload = () => {
        const maxSide = 384;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (!ctx) return reject(new Error('Canvas 初始化失败'));
        ctx.drawImage(img, 0, 0, w, h);
        if (removeWhite) {
          const data = ctx.getImageData(0, 0, w, h);
          const d = data.data;
          for (let i = 0; i < d.length; i += 4) {
            const r = d[i], g = d[i + 1], b = d[i + 2];
            if (r > 238 && g > 238 && b > 238) {
              d[i + 3] = 0;
            }
          }
          ctx.putImageData(data, 0, 0);
        }
        resolve(c.toDataURL('image/png'));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}
