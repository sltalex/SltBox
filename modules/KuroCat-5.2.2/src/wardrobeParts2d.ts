import type { KuroCatEngine } from './catEngine';
import { resolveCustomSkin, type CatSkinConfig, type ResolvedSkin } from './catSkins';
import type { CatDiagramNodeId, CatPart2DId, CustomCatParts2D } from './wardrobeTypes';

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

export interface CatPart2DSpec {
  id: CatPart2DId;
  label: string;
  shortDesc: string;
  bleedHint: string;
  exportW: number;
  exportH: number;
  /** Logical KuroCat units mapped into export canvas at cropScale */
  logicalW: number;
  logicalH: number;
  bleedScale: number;
  paired?: boolean;
}

export const CAT_PART_2D_ORDER: readonly CatPart2DId[] = [
  'ears',
  'head',
  'leftArm',
  'rightArm',
  'body',
  'hindLegs',
  'tail',
];

export const CAT_PART_2D_SPECS: Record<CatPart2DId, CatPart2DSpec> = {
  ears: {
    id: 'ears',
    label: '耳朵',
    shortDesc: '左右猫耳外轮廓与耳蜗纹理',
    bleedHint: '虚线外扩区用于耳朵抖动、飞机耳与头部衔接表现',
    exportW: 360,
    exportH: 220,
    logicalW: 112,
    logicalH: 52,
    bleedScale: 1.2,
    paired: true,
  },
  head: {
    id: 'head',
    label: '头部',
    shortDesc: '与 2D 小猫完全一致的圆润脸颊轮廓（自动保留全套原版动态五官与微表情）',
    bleedHint: '橘色虚线外扩区用于左右转头与转脖子时的无缝衔接；原版动态眼睛（仅支持 RGB 调色）与全套微表情自动保留在最上层',
    exportW: 400,
    exportH: 320,
    logicalW: 124,
    logicalH: 78,
    bleedScale: 1.22,
  },
  leftArm: {
    id: 'leftArm',
    label: '左手臂',
    shortDesc: '上宽下窄微弧形猫臂 + 圆润肉垫小猫爪',
    bleedHint: '虚线外扩区用于手臂抬起、敲键与肩部衔接过渡',
    exportW: 220,
    exportH: 360,
    logicalW: 40,
    logicalH: 82,
    bleedScale: 1.24,
  },
  rightArm: {
    id: 'rightArm',
    label: '右手臂',
    shortDesc: '上宽下窄微弧形猫臂 + 圆润肉垫小猫爪',
    bleedHint: '虚线外扩区用于手臂抬起、敲键与肩部衔接过渡',
    exportW: 220,
    exportH: 360,
    logicalW: 40,
    logicalH: 82,
    bleedScale: 1.24,
  },
  body: {
    id: 'body',
    label: '身体',
    shortDesc: '坐姿梨形猫身与胸口毛色轮廓',
    bleedHint: '虚线外扩区用于呼吸起伏、身体微倾及与脖子衔接过渡',
    exportW: 380,
    exportH: 380,
    logicalW: 148,
    logicalH: 144,
    bleedScale: 1.22,
  },
  hindLegs: {
    id: 'hindLegs',
    label: '后腿',
    shortDesc: '坐姿底部左右双脚与小肉垫',
    bleedHint: '虚线外扩区用于拎起后颈晃动时的后爪边缘表现',
    exportW: 340,
    exportH: 180,
    logicalW: 108,
    logicalH: 32,
    bleedScale: 1.2,
    paired: true,
  },
  tail: {
    id: 'tail',
    label: '尾巴',
    shortDesc: 'S 形翘尾纹理（随摇尾与拍键摆动）',
    bleedHint: '虚线外扩区用于尾巴弯曲、卷睡与拍键时的边缘衔接',
    exportW: 380,
    exportH: 260,
    logicalW: 96,
    logicalH: 58,
    bleedScale: 1.22,
  },
};

// Mirror of KuroCatEngine's exact 2D BODY_SLICES (read-only engine parity)
const BODY_SLICES: readonly Array<{ t: number; hw: number }>[number][] = [
  { t: 0.12, hw: 49 },
  { t: 0.21, hw: 56 },
  { t: 0.30, hw: 60 },
  { t: 0.38, hw: 52 },
  { t: 0.47, hw: 54 },
  { t: 0.57, hw: 62 },
  { t: 0.68, hw: 70 },
  { t: 0.79, hw: 73 },
  { t: 0.90, hw: 69 },
  { t: 0.97, hw: 58 },
  { t: 1.0, hw: 46 },
];

/**
 * Verbatim client 2D ear Bezier path from `engine/catEngine.ts:8715-8761` (all 7 ear shapes).
 * Zero downward bulge — matches built-in & custom client ears pixel-for-pixel!
 */
function traceClientEarPath(
  ctx: CanvasRenderingContext2D,
  earShape: string,
  sideSign: -1 | 1,
  strokeOnly = false,
): void {
  ctx.beginPath();
  if (earShape === 'round') {
    ctx.arc(sideSign * 1, -2, 17.5, Math.PI * 0.92, Math.PI * 2.08);
    if (!strokeOnly) ctx.closePath();
  } else if (earShape === 'tall') {
    ctx.moveTo(sideSign * 16, 18);
    ctx.bezierCurveTo(sideSign * 18, -12, sideSign * 11, -38, sideSign * 2, -37);
    ctx.bezierCurveTo(sideSign * -8, -34, sideSign * -15, -14, sideSign * -17, 10);
    if (!strokeOnly) ctx.closePath();
  } else if (earShape === 'small') {
    ctx.moveTo(sideSign * 14, 12);
    ctx.bezierCurveTo(sideSign * 14, -4, sideSign * 9, -15, sideSign * 2, -14);
    ctx.bezierCurveTo(sideSign * -6, -13, sideSign * -12, -3, sideSign * -14, 8);
    if (!strokeOnly) ctx.closePath();
  } else if (earShape === 'wide') {
    ctx.moveTo(sideSign * 24, 20);
    ctx.bezierCurveTo(sideSign * 28, -8, sideSign * 20, -28, sideSign * 7, -27);
    ctx.bezierCurveTo(sideSign * -8, -23, sideSign * -18, -8, sideSign * -22, 10);
    if (!strokeOnly) ctx.closePath();
  } else if (earShape === 'folded') {
    ctx.moveTo(sideSign * -15, 7);
    ctx.bezierCurveTo(sideSign * -12, -8, sideSign * 2, -15, sideSign * 14, -6);
    ctx.bezierCurveTo(sideSign * 23, 1, sideSign * 24, 15, sideSign * 13, 19);
    ctx.bezierCurveTo(sideSign * 4, 21, sideSign * -7, 15, sideSign * -15, 7);
    if (!strokeOnly) ctx.closePath();
  } else if (earShape === 'floppy') {
    ctx.moveTo(sideSign * -10, -4);
    ctx.bezierCurveTo(sideSign * 2, -12, sideSign * 16, -6, sideSign * 20, 10);
    ctx.bezierCurveTo(sideSign * 25, 29, sideSign * 18, 46, sideSign * 7, 45);
    ctx.bezierCurveTo(sideSign * -5, 44, sideSign * -12, 26, sideSign * -11, 8);
    if (!strokeOnly) ctx.closePath();
  } else {
    ctx.moveTo(sideSign * 19, strokeOnly ? 17 : 20);
    ctx.bezierCurveTo(sideSign * 19, -8, sideSign * 12, -23, sideSign * 3, -21);
    ctx.bezierCurveTo(sideSign * -8, -18, sideSign * -16, -6, sideSign * (strokeOnly ? -19 : -21), strokeOnly ? 5 : 8);
    if (!strokeOnly) ctx.closePath();
  }
}

/**
 * Traces the 1:1 exact KuroCat 2D client part contour centered at (cx, cy) scaled by `unitScale`.
 * When `bleedScale > 1`, traces the expanded dashed bleed margin (for neck/head turning & flex).
 */
export function tracePartContour(
  ctx: CanvasRenderingContext2D,
  part: CatDiagramNodeId,
  cx: number,
  cy: number,
  unitScale: number,
  bleedScale = 1.0,
): void {
  const s = unitScale;
  const b = bleedScale;
  ctx.beginPath();

  if (part === 'head') {
    // 1:1 exact client head from BODY_SLICES[0..3] (catHeight=226 centered at t=0.24)
    const sx = s * b;
    const sy = s * b;
    const rPts = [
      { x: 49, y: -27.1 }, // t=0.12 forehead
      { x: 56, y: -6.8 },  // t=0.21 eyes
      { x: 60, y: 13.6 },  // t=0.30 cheeks widest
      { x: 52, y: 31.6 },  // t=0.38 neck indent
    ];
    ctx.moveTo(cx - 35 * sx, cy - 33.1 * sy);
    ctx.quadraticCurveTo(cx, cy - 31.4 * sy, cx + 35 * sx, cy - 33.1 * sy);
    ctx.lineTo(cx + rPts[0].x * sx, cy + rPts[0].y * sy);
    for (let i = 0; i < rPts.length - 1; i++) {
      const p0 = rPts[i];
      const p1 = rPts[i + 1];
      ctx.quadraticCurveTo(cx + p0.x * sx, cy + p0.y * sy, cx + (p0.x + p1.x) * 0.5 * sx, cy + (p0.y + p1.y) * 0.5 * sy);
    }
    ctx.lineTo(cx + rPts[3].x * sx, cy + rPts[3].y * sy);
    ctx.quadraticCurveTo(cx, cy + 37.5 * sy, cx - rPts[3].x * sx, cy + rPts[3].y * sy);
    for (let i = rPts.length - 1; i > 0; i--) {
      const p0 = rPts[i];
      const p1 = rPts[i - 1];
      ctx.quadraticCurveTo(cx - p0.x * sx, cy + p0.y * sy, cx - (p0.x + p1.x) * 0.5 * sx, cy + (p0.y + p1.y) * 0.5 * sy);
    }
    ctx.lineTo(cx - rPts[0].x * sx, cy + rPts[0].y * sy);
    ctx.closePath();
    return;
  }

  if (part === 'body') {
    // 1:1 exact client pear-shaped torso from BODY_SLICES[3..10] (catHeight=226 centered at t=0.70)
    const sx = s * b;
    const sy = s * b;
    const rPts = [
      { x: 52, y: -72.3 }, // t=0.38 neck
      { x: 54, y: -52.0 }, // t=0.47 upper chest
      { x: 62, y: -29.4 }, // t=0.57 mid chest
      { x: 70, y: -4.5 },  // t=0.68 plump belly
      { x: 73, y: 20.3 },  // t=0.79 widest thighs
      { x: 69, y: 45.2 },  // t=0.90 lower thigh
      { x: 58, y: 61.0 },  // t=0.97 base taper
      { x: 46, y: 67.8 },  // t=1.00 bottom rest
    ];
    ctx.moveTo(cx - rPts[0].x * sx, cy + rPts[0].y * sy);
    ctx.quadraticCurveTo(cx, cy - 75.5 * sy, cx + rPts[0].x * sx, cy + rPts[0].y * sy);
    for (let i = 0; i < rPts.length - 1; i++) {
      const p0 = rPts[i];
      const p1 = rPts[i + 1];
      ctx.quadraticCurveTo(cx + p0.x * sx, cy + p0.y * sy, cx + (p0.x + p1.x) * 0.5 * sx, cy + (p0.y + p1.y) * 0.5 * sy);
    }
    ctx.lineTo(cx + rPts[rPts.length - 1].x * sx, cy + rPts[rPts.length - 1].y * sy);
    ctx.quadraticCurveTo(cx, cy + 73.8 * sy, cx - rPts[rPts.length - 1].x * sx, cy + rPts[rPts.length - 1].y * sy);
    for (let i = rPts.length - 1; i > 0; i--) {
      const p0 = rPts[i];
      const p1 = rPts[i - 1];
      ctx.quadraticCurveTo(cx - p0.x * sx, cy + p0.y * sy, cx - (p0.x + p1.x) * 0.5 * sx, cy + (p0.y + p1.y) * 0.5 * sy);
    }
    ctx.closePath();
    return;
  }

  if (part === 'ears') {
    // 1:1 exact client compact cat ears from drawOneEar / drawCustomEar (straight base, zero bulge!)
    for (const sideSign of [-1, 1] as const) {
      const ecx = cx + sideSign * 34 * s;
      const ecy = cy + 2 * s;
      const es = s * b;
      ctx.moveTo(ecx + sideSign * 19 * es, ecy + 20 * es);
      ctx.bezierCurveTo(
        ecx + sideSign * 19 * es,
        ecy - 8 * es,
        ecx + sideSign * 12 * es,
        ecy - 23 * es,
        ecx + sideSign * 3 * es,
        ecy - 21 * es,
      );
      ctx.bezierCurveTo(
        ecx + sideSign * -8 * es,
        ecy - 18 * es,
        ecx + sideSign * -16 * es,
        ecy - 6 * es,
        ecx + sideSign * -21 * es,
        ecy + 8 * es,
      );
      ctx.closePath();
    }
    return;
  }

  if (part === 'eyes') {
    for (const sideSign of [-1, 1] as const) {
      const ex = cx + sideSign * 24 * s;
      ctx.moveTo(ex + 15.2 * s * b, cy);
      ctx.ellipse(ex, cy, 15.2 * s * b, 13.8 * s * b, 0, 0, Math.PI * 2);
    }
    return;
  }

  if (part === 'leftArm' || part === 'rightArm') {
    // 1:1 exact client drawPlumpCatArm silhouette:
    // rShoulder=15.0 top -> subtle organic outward bow -> tapers slimmer to rWrist=10.6 -> bulbous mitten paw (14.8 x 12.0)!
    const sx = s * b;
    const sy = s * b;
    const bow = (part === 'leftArm' ? -1 : 1) * 4.4;
    const syTop = -35;
    const midY = -6;
    const wy = 20;
    const py = 28;
    const rSh = 15.0;
    const rMid = 12.9;
    const rWr = 10.6;
    const pawRx = 14.8;
    const pawRy = 12.0;

    // Right shoulder -> curved tapered right edge -> wrist pinch -> bulbous mitten paw -> left wrist -> left shoulder
    ctx.moveTo(cx - rSh * sx, cy + syTop * sy);
    ctx.quadraticCurveTo(cx, cy + (syTop - 4.5) * sy, cx + rSh * sx, cy + syTop * sy);
    ctx.quadraticCurveTo(cx + (bow + rMid) * sx, cy + midY * sy, cx + rWr * sx, cy + wy * sy);
    ctx.bezierCurveTo(
      cx + (pawRx + 1.2) * sx,
      cy + (py - 5.5) * sy,
      cx + (pawRx + 0.5) * sx,
      cy + (py + pawRy * 0.85) * sy,
      cx,
      cy + (py + pawRy) * sy,
    );
    ctx.bezierCurveTo(
      cx - (pawRx + 0.5) * sx,
      cy + (py + pawRy * 0.85) * sy,
      cx - (pawRx + 1.2) * sx,
      cy + (py - 5.5) * sy,
      cx - rWr * sx,
      cy + wy * sy,
    );
    ctx.quadraticCurveTo(cx + (bow - rMid) * sx, cy + midY * sy, cx - rSh * sx, cy + syTop * sy);
    ctx.closePath();
    return;
  }

  if (part === 'hindLegs') {
    for (const sideSign of [-1, 1] as const) {
      const fx = cx + sideSign * 34 * s;
      ctx.moveTo(fx + 15.0 * s * b, cy);
      ctx.ellipse(fx, cy, 15.0 * s * b, 11.8 * s * b, 0, 0, Math.PI * 2);
    }
    return;
  }

  // Tail: 1:1 exact client rest S-hook cat tail (engine/catEngine.ts:5196-5201)
  const sx = s * b;
  const sy = s * b;
  const p0 = { x: cx - 35 * sx, y: cy + 17.5 * sy };
  const c1 = { x: cx - 1 * sx, y: cy + 21.5 * sy };
  const c2 = { x: cx + 3 * sx, y: cy - 16.5 * sy };
  const p3 = { x: cx + 35 * sx, y: cy - 17.5 * sy };
  const halfW = 9.0 * s * b;
  const samples = 20;
  const upper: Array<{ x: number; y: number }> = [];
  const lower: Array<{ x: number; y: number }> = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const m = 1 - t;
    const x = m * m * m * p0.x + 3 * m * m * t * c1.x + 3 * m * t * t * c2.x + t * t * t * p3.x;
    const y = m * m * m * p0.y + 3 * m * m * t * c1.y + 3 * m * t * t * c2.y + t * t * t * p3.y;
    const dx = 3 * m * m * (c1.x - p0.x) + 6 * m * t * (c2.x - c1.x) + 3 * t * t * (p3.x - c2.x);
    const dy = 3 * m * m * (c1.y - p0.y) + 6 * m * t * (c2.y - c1.y) + 3 * t * t * (p3.y - c2.y);
    const len = Math.max(0.001, Math.hypot(dx, dy));
    const nx = -dy / len;
    const ny = dx / len;
    upper.push({ x: x + nx * halfW, y: y + ny * halfW });
    lower.push({ x: x - nx * halfW, y: y - ny * halfW });
  }
  ctx.moveTo(upper[0].x, upper[0].y);
  for (let i = 1; i < upper.length; i++) ctx.lineTo(upper[i].x, upper[i].y);
  const tipAngle = Math.atan2(p3.y - c2.y, p3.x - c2.x);
  ctx.arc(p3.x, p3.y, halfW, tipAngle - Math.PI / 2, tipAngle + Math.PI / 2, false);
  for (let i = lower.length - 1; i >= 0; i--) ctx.lineTo(lower[i].x, lower[i].y);
  const rootAngle = Math.atan2(c1.y - p0.y, c1.x - p0.x);
  ctx.arc(p0.x, p0.y, halfW, rootAngle + Math.PI / 2, rootAngle - Math.PI / 2, false);
  ctx.closePath();
}

/** Compute the exact scale that maps a part's logical units into its export canvas with bleed padding */
export function getPartExportUnitScale(part: CatPart2DId): number {
  const spec = CAT_PART_2D_SPECS[part];
  const padW = spec.logicalW * spec.bleedScale * 1.08;
  const padH = spec.logicalH * spec.bleedScale * 1.08;
  return Math.min(spec.exportW / padW, spec.exportH / padH);
}

// =========================================================================
// Exploded 2D Cat Blueprint Diagram (Step 2 — inspired by Reference Image 2)
// =========================================================================

interface DiagramSlotLayout {
  part: CatDiagramNodeId;
  cx: number;
  cy: number;
  scale: number;
  labelX: number;
  labelY: number;
  connectorFrom: [number, number];
  connectorTo: [number, number];
  hitR: { rx: number; ry: number };
}

const DIAGRAM_W = 540;
const DIAGRAM_H = 440;

const DIAGRAM_LAYOUT: readonly DiagramSlotLayout[] = [
  {
    part: 'ears',
    cx: 270,
    cy: 56,
    scale: 0.96,
    labelX: 270,
    labelY: 16,
    connectorFrom: [270, 82],
    connectorTo: [270, 114],
    hitR: { rx: 64, ry: 34 },
  },
  {
    part: 'eyes',
    cx: 122,
    cy: 112,
    scale: 0.88,
    labelX: 122,
    labelY: 146,
    connectorFrom: [164, 118],
    connectorTo: [204, 146],
    hitR: { rx: 46, ry: 28 },
  },
  {
    part: 'head',
    cx: 270,
    cy: 152,
    scale: 0.96,
    labelX: 270,
    labelY: 204,
    connectorFrom: [270, 194],
    connectorTo: [270, 224],
    hitR: { rx: 64, ry: 44 },
  },
  {
    part: 'leftArm',
    cx: 108,
    cy: 266,
    scale: 0.92,
    labelX: 108,
    labelY: 320,
    connectorFrom: [130, 256],
    connectorTo: [202, 272],
    hitR: { rx: 32, ry: 46 },
  },
  {
    part: 'rightArm',
    cx: 432,
    cy: 266,
    scale: 0.92,
    labelX: 432,
    labelY: 320,
    connectorFrom: [410, 256],
    connectorTo: [338, 272],
    hitR: { rx: 32, ry: 46 },
  },
  {
    part: 'body',
    cx: 270,
    cy: 292,
    scale: 0.92,
    labelX: 270,
    labelY: 374,
    connectorFrom: [270, 360],
    connectorTo: [270, 392],
    hitR: { rx: 72, ry: 68 },
  },
  {
    part: 'hindLegs',
    cx: 270,
    cy: 406,
    scale: 0.88,
    labelX: 270,
    labelY: 430,
    connectorFrom: [270, 362],
    connectorTo: [270, 392],
    hitR: { rx: 56, ry: 22 },
  },
  {
    part: 'tail',
    cx: 432,
    cy: 376,
    scale: 0.95,
    labelX: 432,
    labelY: 416,
    connectorFrom: [386, 376],
    connectorTo: [332, 342],
    hitR: { rx: 54, ry: 34 },
  },
];

const MAX_PART_IMG_CACHE = 24;
const partImgCache = new Map<string, HTMLImageElement>();

function getPartImg(dataUrl: string | undefined, onLoaded?: () => void): HTMLImageElement | null {
  if (!dataUrl) return null;
  let img = partImgCache.get(dataUrl);
  if (img) {
    // Refresh LRU order
    partImgCache.delete(dataUrl);
    partImgCache.set(dataUrl, img);
  } else {
    if (partImgCache.size >= MAX_PART_IMG_CACHE) {
      const oldestKey = partImgCache.keys().next().value;
      if (oldestKey !== undefined) partImgCache.delete(oldestKey);
    }
    img = new Image();
    if (onLoaded) img.onload = onLoaded;
    img.src = dataUrl;
    partImgCache.set(dataUrl, img);
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}

export interface PartsDiagramController {
  render: () => void;
  destroy: () => void;
}

export function mountParts2DDiagram(
  canvas: HTMLCanvasElement,
  getState: () => { parts: CustomCatParts2D; skin: CatSkinConfig },
  onSelectNode: (node: CatDiagramNodeId) => void,
): PartsDiagramController {
  let hoveredPart: CatDiagramNodeId | null = null;

  const hitTest = (clientX: number, clientY: number): CatDiagramNodeId | null => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = ((clientX - rect.left) / rect.width) * DIAGRAM_W;
    const y = ((clientY - rect.top) / rect.height) * DIAGRAM_H;
    for (const item of DIAGRAM_LAYOUT) {
      const dx = (x - item.cx) / item.hitR.rx;
      const dy = (y - item.cy) / item.hitR.ry;
      if (dx * dx + dy * dy <= 1.08) return item.part;
      // Also allow clicking pill label directly
      if (Math.abs(x - item.labelX) <= 44 && Math.abs(y - item.labelY) <= 13) return item.part;
    }
    return null;
  };

  const render = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(DIAGRAM_W * dpr);
    const h = Math.round(DIAGRAM_H * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { parts, skin } = getState();
    const furCol = skin.furColor || '#faf6ef';
    const leftEyeCol = skin.eyeColorTop || '#e8b938';
    const rightEyeCol = skin.rightEyeColorTop || leftEyeCol;
    const isDarkFur =
      furCol.startsWith('#') &&
      furCol.length === 7 &&
      parseInt(furCol.slice(1, 3), 16) * 0.299 +
        parseInt(furCol.slice(3, 5), 16) * 0.587 +
        parseInt(furCol.slice(5, 7), 16) * 0.114 <
        90;

    ctx.save();
    ctx.scale(dpr, dpr);

    // 1) Warm studio blueprint parchment background + subtle dot grid (matching Image 2!)
    ctx.fillStyle = '#f6f2ea';
    ctx.fillRect(0, 0, DIAGRAM_W, DIAGRAM_H);

    ctx.fillStyle = 'rgba(135, 118, 96, 0.22)';
    for (let gx = 16; gx < DIAGRAM_W; gx += 20) {
      for (let gy = 16; gy < DIAGRAM_H; gy += 20) {
        ctx.beginPath();
        ctx.arc(gx, gy, 1, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 2) Dashed anatomy connector lines
    ctx.save();
    ctx.strokeStyle = 'rgba(166, 150, 130, 0.55)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([4, 4]);
    for (const item of DIAGRAM_LAYOUT) {
      ctx.beginPath();
      ctx.moveTo(item.connectorFrom[0], item.connectorFrom[1]);
      ctx.lineTo(item.connectorTo[0], item.connectorTo[1]);
      ctx.stroke();
    }
    ctx.restore();

    // 3) Draw each exploded part silhouette (with custom cropped texture if uploaded, or live RGB eyes!)
    for (const item of DIAGRAM_LAYOUT) {
      const isEyes = item.part === 'eyes';
      const uploadPart: CatPart2DId | null = isEyes ? null : (item.part as CatPart2DId);
      const partData = uploadPart ? parts[uploadPart] : undefined;
      const isHovered = hoveredPart === item.part;
      const hasCustom = Boolean(partData?.croppedDataUrl);

      ctx.save();
      if (isHovered) {
        ctx.shadowColor = isEyes ? 'rgba(32, 165, 155, 0.36)' : 'rgba(217, 115, 48, 0.35)';
        ctx.shadowBlur = 12;
      } else {
        ctx.shadowColor = 'rgba(72, 58, 42, 0.12)';
        ctx.shadowBlur = 6;
        ctx.shadowOffsetY = 2;
      }

      if (isEyes) {
        // Draw left & right eyes individually with live RGB colors (supports heterochromia!)
        for (const sgn of [-1, 1] as const) {
          const ex = item.cx + sgn * 24 * item.scale;
          ctx.fillStyle = sgn === -1 ? leftEyeCol : rightEyeCol;
          ctx.beginPath();
          ctx.ellipse(ex, item.cy, 15.2 * item.scale, 13.8 * item.scale, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        tracePartContour(ctx, item.part, item.cx, item.cy, item.scale, 1.0);
        const defaultFill =
          item.part === 'ears'
            ? skin.earOuterColor || furCol
            : item.part === 'tail'
              ? skin.tailColor || furCol
              : item.part === 'leftArm' || item.part === 'rightArm'
                ? skin.armColor || furCol
                : item.part === 'hindLegs'
                  ? skin.pawColor || furCol
                  : furCol;
        ctx.fillStyle = hasCustom ? '#ffffff' : defaultFill;
        ctx.fill();
      }

      // Clipped custom texture OR clean default detail hints
      ctx.save();
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      tracePartContour(ctx, item.part, item.cx, item.cy, item.scale, 1.0);
      ctx.clip();

      if (uploadPart && hasCustom && partData?.croppedDataUrl) {
        const img = getPartImg(partData.croppedDataUrl, () => render());
        if (img) {
          const spec = CAT_PART_2D_SPECS[uploadPart];
          const expUnit = getPartExportUnitScale(uploadPart);
          const drawScale = item.scale / expUnit;
          const dw = spec.exportW * drawScale;
          const dh = spec.exportH * drawScale;
          ctx.drawImage(img, item.cx - dw / 2, item.cy - dh / 2, dw, dh);
        }
        // Even on custom uploaded head, overlay live RGB reference eyes on the diagram so user sees the look!
        if (uploadPart === 'head') {
          for (const sgn of [-1, 1] as const) {
            const ex = item.cx + sgn * 22 * item.scale;
            ctx.fillStyle = sgn === -1 ? leftEyeCol : rightEyeCol;
            ctx.beginPath();
            ctx.ellipse(ex, item.cy - 1 * item.scale, 11.8 * item.scale, 10.6 * item.scale, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#18181f';
            ctx.beginPath();
            ctx.ellipse(ex, item.cy - 1 * item.scale, 3.8 * item.scale, 7.6 * item.scale, 0, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else {
        // Subtle default anatomical cues inside the silhouette
        if (item.part === 'ears') {
          ctx.fillStyle = skin.earInnerColor || '#f2b8c4';
          for (const sgn of [-1, 1] as const) {
            const ecx = item.cx + sgn * 34 * item.scale;
            const ecy = item.cy + 2 * item.scale;
            ctx.beginPath();
            ctx.moveTo(ecx + sgn * 10 * item.scale, ecy + 10 * item.scale);
            ctx.bezierCurveTo(
              ecx + sgn * 10 * item.scale,
              ecy - 3 * item.scale,
              ecx + sgn * 6 * item.scale,
              ecy - 12 * item.scale,
              ecx + sgn * 2 * item.scale,
              ecy - 10 * item.scale,
            );
            ctx.bezierCurveTo(
              ecx + sgn * -4 * item.scale,
              ecy - 8 * item.scale,
              ecx + sgn * -8 * item.scale,
              ecy - 1 * item.scale,
              ecx + sgn * -9 * item.scale,
              ecy + 8 * item.scale,
            );
            ctx.closePath();
            ctx.fill();
          }
        } else if (isEyes) {
          for (const sgn of [-1, 1] as const) {
            const ex = item.cx + sgn * 24 * item.scale;
            ctx.fillStyle = '#17161c';
            ctx.beginPath();
            ctx.ellipse(ex, item.cy, 4.5 * item.scale, 9.5 * item.scale, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(ex - 3.5 * item.scale, item.cy - 4.5 * item.scale, 2.5 * item.scale, 0, Math.PI * 2);
            ctx.fill();
          }
        } else if (item.part === 'head') {
          // Cute reference face on default head with live RGB eyes
          for (const sgn of [-1, 1] as const) {
            const ex = item.cx + sgn * 22 * item.scale;
            ctx.fillStyle = sgn === -1 ? leftEyeCol : rightEyeCol;
            ctx.beginPath();
            ctx.ellipse(ex, item.cy - 1 * item.scale, 12.5 * item.scale, 11.2 * item.scale, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#18181f';
            ctx.beginPath();
            ctx.ellipse(ex, item.cy - 1 * item.scale, 4 * item.scale, 8 * item.scale, 0, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.fillStyle = skin.noseColor || '#f29aa8';
          ctx.beginPath();
          ctx.arc(item.cx, item.cy + 11 * item.scale, 3.2 * item.scale, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = isDarkFur ? 'rgba(255,255,255,0.55)' : 'rgba(62,52,44,0.65)';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(item.cx - 5.5, item.cy + 16);
          ctx.quadraticCurveTo(item.cx - 2.5, item.cy + 19, item.cx, item.cy + 16);
          ctx.quadraticCurveTo(item.cx + 2.5, item.cy + 19, item.cx + 5.5, item.cy + 16);
          ctx.stroke();
        } else if (item.part === 'hindLegs') {
          ctx.fillStyle = '#f2a4b4';
          for (const sgn of [-1, 1] as const) {
            const fx = item.cx + sgn * 34 * item.scale;
            ctx.beginPath();
            ctx.ellipse(fx, item.cy + 2.5, 4.2, 3.2, 0, 0, Math.PI * 2);
            ctx.fill();
            for (const dx of [-5, 0, 5]) {
              ctx.beginPath();
              ctx.arc(fx + dx, item.cy - 3.5, 1.8, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
      }
      ctx.restore();

      // Contour outline
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      tracePartContour(ctx, item.part, item.cx, item.cy, item.scale, 1.0);
      ctx.strokeStyle = isHovered
        ? isEyes
          ? '#1e8f85'
          : '#d96b27'
        : isEyes
          ? 'rgba(38, 146, 136, 0.72)'
          : hasCustom
            ? '#3b9b6a'
            : isDarkFur
              ? 'rgba(130, 124, 118, 0.85)'
              : 'rgba(168, 154, 138, 0.85)';
      ctx.lineWidth = isHovered ? 2.4 : hasCustom || isEyes ? 2.0 : 1.5;
      ctx.stroke();
      ctx.restore();

      // 4) Pill label
      const text = isEyes
        ? '🎨 眼睛 RGB'
        : hasCustom
          ? `✓ ${CAT_PART_2D_SPECS[uploadPart!].label}`
          : CAT_PART_2D_SPECS[uploadPart!].label;
      ctx.save();
      ctx.font = '600 11.5px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
      const tw = ctx.measureText(text).width;
      const pw = tw + 16;
      const ph = 20;
      ctx.fillStyle = isHovered
        ? isEyes
          ? '#1e8f85'
          : '#d96b27'
        : isEyes
          ? '#eefaf8'
          : hasCustom
            ? '#2b8a5a'
            : '#ffffff';
      ctx.strokeStyle = isHovered
        ? isEyes
          ? '#1e8f85'
          : '#d96b27'
        : isEyes
          ? 'rgba(30, 143, 133, 0.55)'
          : hasCustom
            ? '#2b8a5a'
            : 'rgba(160, 146, 128, 0.45)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      traceRoundRectPath(ctx, item.labelX - pw / 2, item.labelY - ph / 2, pw, ph, 999);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isHovered || hasCustom ? '#ffffff' : isEyes ? '#156c64' : '#4a4037';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, item.labelX, item.labelY + 0.5);
      ctx.restore();
    }

    ctx.restore();
  };

  const onMove = (e: PointerEvent) => {
    const hit = hitTest(e.clientX, e.clientY);
    if (hit !== hoveredPart) {
      hoveredPart = hit;
      canvas.style.cursor = hit ? 'pointer' : 'default';
      render();
    }
  };
  const onLeave = () => {
    if (hoveredPart !== null) {
      hoveredPart = null;
      canvas.style.cursor = 'default';
      render();
    }
  };
  const onClick = (e: MouseEvent) => {
    const hit = hitTest(e.clientX, e.clientY);
    if (hit) onSelectNode(hit);
  };

  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('click', onClick);
  render();

  return {
    render,
    destroy: () => {
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('click', onClick);
    },
  };
}

// =========================================================================
// Live 2D Custom Parts Compositor (runs inside studio2D.onAfterRender)
// =========================================================================

interface PawLike {
  side: 'left' | 'right';
  pos: { x: number; y: number };
  idleWeight: number;
  curlWeight: number;
  mode: string;
  impactSquash?: number;
}

interface Engine2DInternals {
  getViewportTransform: () => { offsetX: number; offsetY: number; uniformScale: number };
  spinePoint: (t: number, breath: number) => { x: number; y: number };
  getLiveShoulder?: (paw: PawLike, breath: number) => { x: number; y: number };
  getLiveCurledPawPos?: (paw: PawLike, breath: number) => { x: number; y: number };
  catBreed?: string;
  idleAct?: { kind: string; side?: number; t0: number; dur: number } | null;
  breathPhase: number;
  sleepAmount: number;
  headTilt: number;
  faceTurnX: number;
  squintAmount?: number;
  elapsed?: number;
  scruffAmount?: number;
  scruffSwing?: number;
  typingHunch?: number;
  peekAmount: number;
  peekTransform: { tx: number; ty: number; rot: number; pivotX: number; pivotY: number };
  earPerkSpring?: { x: number };
  earTwitchLeft?: number;
  earTwitchRight?: number;
  groomEarPressLeft?: number;
  groomEarPressRight?: number;
  leftPaw?: PawLike;
  rightPaw?: PawLike;
  mouseLeftPress?: number;
  mouseRightPress?: number;
  mouseMiddlePress?: number;
  catTail?: { reach?: number; impactSquash?: number };
  liveTailCurvePts?: Array<{ x: number; y: number }>;
  chinAmount?: number;
  kneadAmount?: number;
  treatBlissAmt?: number;
  yawnAmount?: number;
  stretchAmount?: number;
  groomAmount?: number;
  privacyClose?: number;
  isBlinking?: boolean;
  blinkProgress?: number;
  dizzyAmount?: number;
  tailYowlAmount?: number;
  boopCrossEye?: number;
  privacyMode?: boolean;
  gamepadActive?: boolean;
  showKeyBubbles?: boolean;
  customSkin?: ResolvedSkin | null;
  drawEyes?: (ctx: CanvasRenderingContext2D, cx: number, eyeY: number) => void;
  drawCustomEyes?: (ctx: CanvasRenderingContext2D, s: ResolvedSkin, cx: number, eyeY: number) => void;
  drawYawnOrLickMouth?: (ctx: CanvasRenderingContext2D, cx: number, rimColor: string) => void;
  drawCatAliveFx?: (ctx: CanvasRenderingContext2D, now: number, breath: number) => void;
  drawScreenEdgePeekPaws?: (ctx: CanvasRenderingContext2D, peekP: number) => void;
  drawKeyBubbles?: (ctx: CanvasRenderingContext2D) => void;
  drawMouseBadges?: (ctx: CanvasRenderingContext2D) => void;
}

const MAX_TAIL_RIBBON_CACHE = 8;
const tailRibbonCache = new Map<string, HTMLCanvasElement>();

let armScratchCanvas: HTMLCanvasElement | null = null;

function getArmScratch(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (!armScratchCanvas) {
    armScratchCanvas = document.createElement('canvas');
  }
  const cw = Math.max(2, Math.ceil(w));
  const ch = Math.max(2, Math.ceil(h));
  if (armScratchCanvas.width < cw) armScratchCanvas.width = cw;
  if (armScratchCanvas.height < ch) armScratchCanvas.height = ch;
  const sctx = armScratchCanvas.getContext('2d');
  if (!sctx) return null;
  sctx.setTransform(1, 0, 0, 1, 0, 0);
  sctx.clearRect(0, 0, cw, ch);
  return { canvas: armScratchCanvas, ctx: sctx };
}

function colorWithAlpha(color: string, alpha: number): string {
  const a = Math.max(0, Math.min(1, alpha)).toFixed(3);
  const c = color.trim();
  const hex = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }
  const rgb = c.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (rgb) {
    return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${a})`;
  }
  return `rgba(93, 81, 72, ${a})`;
}

/**
 * Unrolls the user-cropped S-hook tail PNG ONCE into a 100%-opaque straight horizontal ribbon
 * (root u=0 on left -> tip u=1 on right) by sampling strictly inside the rest S-hook centerline.
 * This lets the live tail bend in ANY direction (forward, reverse curl, swan-neck pat, scruff dangle,
 * poke recoil, sleep curl) with complete, gap-free texture on BOTH sides!
 */
function getStraightTailRibbon(dataUrl: string, tailImg: HTMLImageElement): HTMLCanvasElement | null {
  const cached = tailRibbonCache.get(dataUrl);
  if (cached) {
    tailRibbonCache.delete(dataUrl);
    tailRibbonCache.set(dataUrl, cached);
    return cached;
  }

  const spec = CAT_PART_2D_SPECS.tail;
  const sw = tailImg.naturalWidth || tailImg.width;
  const sh = tailImg.naturalHeight || tailImg.height;
  if (sw < 4 || sh < 4) return null;

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = sw;
  srcCanvas.height = sh;
  const sctx = srcCanvas.getContext('2d');
  if (!sctx) return null;
  sctx.drawImage(tailImg, 0, 0, sw, sh);
  const srcData = sctx.getImageData(0, 0, sw, sh).data;

  const outW = 192;
  const outH = 48;
  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = outW;
  dstCanvas.height = outH;
  const dctx = dstCanvas.getContext('2d');
  if (!dctx) return null;
  const dstImg = dctx.createImageData(outW, outH);
  const dstData = dstImg.data;

  const expUnit = getPartExportUnitScale('tail');
  const exCx = spec.exportW * 0.5;
  const exCy = spec.exportH * 0.5;
  const scaleX = sw / spec.exportW;
  const scaleY = sh / spec.exportH;

  // 1:1 exact rest S-hook Bezier matching tracePartContour('tail') & engine/catEngine.ts:5196-5201
  const p0 = { x: -35, y: 17.5 };
  const c1 = { x: -1, y: 21.5 };
  const c2 = { x: 3, y: -16.5 };
  const p3 = { x: 35, y: -17.5 };
  const sampleHalfW = 9.0 * 0.84; // stay inside the solid inner fur core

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
      const sx = Math.max(0, Math.min(sw - 1, Math.round((exCx + lx * expUnit) * scaleX)));
      const sy = Math.max(0, Math.min(sh - 1, Math.round((exCy + ly * expUnit) * scaleY)));
      const sOff = (sy * sw + sx) * 4;
      const dOff = (iy * outW + ix) * 4;
      dstData[dOff] = srcData[sOff];
      dstData[dOff + 1] = srcData[sOff + 1];
      dstData[dOff + 2] = srcData[sOff + 2];
      dstData[dOff + 3] = srcData[sOff + 3];
    }
  }

  dctx.putImageData(dstImg, 0, 0);
  if (tailRibbonCache.size >= MAX_TAIL_RIBBON_CACHE) {
    const oldestKey = tailRibbonCache.keys().next().value;
    if (oldestKey !== undefined) {
      const evicted = tailRibbonCache.get(oldestKey);
      if (evicted) {
        evicted.width = 0;
        evicted.height = 0;
      }
      tailRibbonCache.delete(oldestKey);
    }
  }
  tailRibbonCache.set(dataUrl, dstCanvas);
  srcCanvas.width = 0;
  srcCanvas.height = 0;
  return dstCanvas;
}

const TAIL_ENGINE_US = [0.22, 0.36, 0.5, 0.64, 0.78, 0.9] as const;

/**
 * Recovers the exact cubic Bezier (cp1, cp2) from engine/catEngine.ts's cached `liveTailCurvePts`
 * and samples `segments + 1` smooth points from root (u=0) to tip (u=1).
 */
function sampleExactTailCurve(
  startX: number,
  startY: number,
  pts: Array<{ x: number; y: number }> | undefined,
  segments = 28,
): {
  curvePts: Array<{ x: number; y: number }>;
  p0: { x: number; y: number };
  cp1: { x: number; y: number };
  cp2: { x: number; y: number };
  p3: { x: number; y: number };
  tipAngle: number;
} {
  const p0 = { x: startX, y: startY };
  let cp1 = { x: startX + 34, y: startY + 4 };
  let cp2 = { x: startX + 38, y: startY - 34 };
  let p3 = { x: startX + 70, y: startY - 35 };

  if (pts && pts.length === 7) {
    p3 = pts[6];
    let sAA = 0;
    let sAB = 0;
    let sBB = 0;
    let sAx = 0;
    let sBx = 0;
    let sAy = 0;
    let sBy = 0;
    for (let k = 0; k < 6; k++) {
      const u = TAIL_ENGINE_US[k];
      const m = 1 - u;
      const a = 3 * m * m * u;
      const b = 3 * m * u * u;
      const m3 = m * m * m;
      const u3 = u * u * u;
      const rx = pts[k].x - m3 * p0.x - u3 * p3.x;
      const ry = pts[k].y - m3 * p0.y - u3 * p3.y;
      sAA += a * a;
      sAB += a * b;
      sBB += b * b;
      sAx += a * rx;
      sBx += b * rx;
      sAy += a * ry;
      sBy += b * ry;
    }
    const det = sAA * sBB - sAB * sAB;
    if (Math.abs(det) > 1e-6) {
      cp1 = {
        x: (sBB * sAx - sAB * sBx) / det,
        y: (sBB * sAy - sAB * sBy) / det,
      };
      cp2 = {
        x: (sAA * sBx - sAB * sAx) / det,
        y: (sAA * sBy - sAB * sAy) / det,
      };
    }
  } else if (pts && pts.length >= 2) {
    p3 = pts[pts.length - 1];
    cp1 = pts[Math.floor(pts.length / 3)];
    cp2 = pts[Math.floor((pts.length * 2) / 3)];
  }

  const curvePts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i <= segments; i++) {
    const u = i / segments;
    const m = 1 - u;
    curvePts.push({
      x: m * m * m * p0.x + 3 * m * m * u * cp1.x + 3 * m * u * u * cp2.x + u * u * u * p3.x,
      y: m * m * m * p0.y + 3 * m * m * u * cp1.y + 3 * m * u * u * cp2.y + u * u * u * p3.y,
    });
  }
  const tipAngle = Math.atan2(p3.y - cp2.y, p3.x - cp2.x);
  return { curvePts, p0, cp1, cp2, p3, tipAngle };
}

/** Traces a clean rounded-cap corridor of half-width `halfW` along a sampled centerline */
function traceCorridorPath(
  ctx: CanvasRenderingContext2D,
  pts: Array<{ x: number; y: number }>,
  halfW: number,
): void {
  const upPts: Array<{ x: number; y: number }> = [];
  const loPts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < pts.length; i++) {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    const tdx = next.x - prev.x;
    const tdy = next.y - prev.y;
    const tlen = Math.max(0.001, Math.hypot(tdx, tdy));
    const nx = -tdy / tlen;
    const ny = tdx / tlen;
    upPts.push({ x: pts[i].x + nx * halfW, y: pts[i].y + ny * halfW });
    loPts.push({ x: pts[i].x - nx * halfW, y: pts[i].y - ny * halfW });
  }
  ctx.beginPath();
  ctx.moveTo(upPts[0].x, upPts[0].y);
  for (let i = 1; i < upPts.length; i++) ctx.lineTo(upPts[i].x, upPts[i].y);
  const tip = pts[pts.length - 1];
  const prevTip = pts[pts.length - 2];
  const tipAng = Math.atan2(tip.y - prevTip.y, tip.x - prevTip.x);
  ctx.arc(tip.x, tip.y, halfW, tipAng - Math.PI / 2, tipAng + Math.PI / 2, false);
  for (let i = loPts.length - 1; i >= 0; i--) ctx.lineTo(loPts[i].x, loPts[i].y);
  const rootAng = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
  ctx.arc(pts[0].x, pts[0].y, halfW, rootAng + Math.PI / 2, rootAng - Math.PI / 2, false);
  ctx.closePath();
}

export function hasAnyCustomParts2D(parts: CustomCatParts2D): boolean {
  return CAT_PART_2D_ORDER.some((k) => Boolean(parts[k]?.croppedDataUrl));
}

function drawCroppedTextureInSpace(
  ctx: CanvasRenderingContext2D,
  part: CatPart2DId,
  img: HTMLImageElement,
  cx: number,
  cy: number,
  scaleX = 1,
  scaleY = 1,
): void {
  const spec = CAT_PART_2D_SPECS[part];
  const expUnit = getPartExportUnitScale(part);
  const w = (spec.exportW / expUnit) * scaleX;
  const h = (spec.exportH / expUnit) * scaleY;
  ctx.drawImage(img, cx - w / 2, cy - h / 2, w, h);
}

export interface DrawCustomParts2DOptions {
  /** True when caller already applied viewport (offsetX/offsetY/uniformScale) + fishing catShiftY/peek transforms. */
  inCatSpace?: boolean;
  /** Skip desk/idle/reaching arms (used during active 2D fishing where arms grip the rod via drawCustomFishingArm2D). */
  skipArms?: boolean;
  /** Skip alive comic FX, edge-peek paws, and keycap/mouse bubbles (used during 2D fishing). */
  skipOverlays?: boolean;
}

function renderPlumpCustomArm2D(
  ctx: CanvasRenderingContext2D,
  partId: 'leftArm' | 'rightArm',
  armImg: HTMLImageElement,
  sxIn: number,
  sy: number,
  px: number,
  py: number,
  squash: number,
  withCrease: boolean,
  alpha: number,
  style: {
    scratchScale: number;
    isNativeBuiltin: boolean;
    resolvedSkin: ResolvedSkin;
    hasBodyImg: boolean;
    armEdgeCol: string | null;
    armCreaseCol: string | null;
  },
): void {
  const { scratchScale, isNativeBuiltin, resolvedSkin, hasBodyImg, armEdgeCol, armCreaseCol } = style;
  const side: 'left' | 'right' = partId === 'leftArm' ? 'left' : 'right';
  let sx = sxIn;
  if (!isNativeBuiltin && resolvedSkin.isDarkBase && resolvedSkin.bellyBibColor) {
    sx += side === 'left' ? -5 : 5;
  }

  const dx = px - sx;
  const dy = py - sy;
  const len = Math.max(1, Math.hypot(dx, dy));
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;

  const wristDist = Math.max(6, len - 8);
  const wx = sx + ux * wristDist;
  const wy = sy + uy * wristDist;

  const rShoulder = isNativeBuiltin
    ? 15.0
    : resolvedSkin.isDarkBase && resolvedSkin.bellyBibColor
      ? 13.8
      : 15.2;
  const rWrist = isNativeBuiltin ? 10.6 : 10.8;
  const pawRx = 14.8 * (1 + squash * 0.14);
  const pawRy = 12.0 * (1 - squash * 0.12);

  // Exact organic plush kitten-arm bow (engine/catEngine.ts:7672-7675 & 9313-9316)
  const bowSide = side === 'left' ? -1 : 1;
  const bowAmp = Math.min(7.5, len * 0.052);
  const midX = (sx + wx) * 0.5 + bowSide * bowAmp * Math.abs(uy);
  const midY = (sy + wy) * 0.5 + bowAmp * 0.45 * Math.abs(ux);

  const pad = 24;
  const minX = Math.floor(Math.min(sx, midX, wx, px) - pad);
  const minY = Math.floor(Math.min(sy, midY, wy, py) - pad);
  const maxX = Math.ceil(Math.max(sx, midX, wx, px) + pad);
  const maxY = Math.ceil(Math.max(sy, midY, wy, py) + pad);
  const boxW = Math.max(2, maxX - minX);
  const boxH = Math.max(2, maxY - minY);
  const pixW = Math.ceil(boxW * scratchScale);
  const pixH = Math.ceil(boxH * scratchScale);
  const scratch = getArmScratch(pixW, pixH);
  if (!scratch) return;
  const sctx = scratch.ctx;

  sctx.save();
  sctx.setTransform(scratchScale, 0, 0, scratchScale, -minX * scratchScale, -minY * scratchScale);

  const ang = Math.atan2(dy, dx) - Math.PI / 2;
  const pawExtent = Math.hypot(ux * pawRx, uy * pawRy);
  const texScaleY = (len + pawExtent + 6) / 75;
  const texScaleX = (uy < -0.15 ? -1 : 1) * 1.34;
  const drawArmTex = () => {
    sctx.save();
    sctx.translate(sx, sy);
    sctx.rotate(ang);
    drawCroppedTextureInSpace(sctx, partId, armImg, 0, -3 + 35 * texScaleY, texScaleX, texScaleY);
    sctx.restore();
  };

  // Pass A: exact tapered bowed arm shaft (with +0.45px AA cover)
  const aa = 0.45;
  sctx.save();
  sctx.beginPath();
  sctx.moveTo(sx + nx * (rShoulder + aa), sy + ny * (rShoulder + aa));
  sctx.quadraticCurveTo(
    midX + nx * (rShoulder * 0.86 + aa),
    midY + ny * (rShoulder * 0.86 + aa),
    wx + nx * (rWrist + aa),
    wy + ny * (rWrist + aa),
  );
  sctx.lineTo(wx - nx * (rWrist + aa), wy - ny * (rWrist + aa));
  sctx.quadraticCurveTo(
    midX - nx * (rShoulder * 0.86 + aa),
    midY - ny * (rShoulder * 0.86 + aa),
    sx - nx * (rShoulder + aa),
    sy - ny * (rShoulder + aa),
  );
  sctx.closePath();
  sctx.clip();
  drawArmTex();
  sctx.restore();

  // Pass B: exact bulbous rounded mitten paw ball seamlessly aligned to same arm texture!
  sctx.save();
  sctx.beginPath();
  sctx.ellipse(px, py, pawRx + aa, pawRy + aa, 0, 0, Math.PI * 2);
  sctx.clip();
  drawArmTex();
  sctx.restore();

  // Seamless shoulder melt (alpha 0 -> 1 over first 12%, eliminating any hard blunt cap on the chest!)
  sctx.globalCompositeOperation = 'destination-in';
  const fadeGrad = sctx.createLinearGradient(sx, sy, px, py);
  const fadeEnd = !isNativeBuiltin && resolvedSkin.isDarkBase && !hasBodyImg ? 0.06 : 0.12;
  fadeGrad.addColorStop(0.0, 'rgba(0, 0, 0, 0.0)');
  fadeGrad.addColorStop(fadeEnd, 'rgba(0, 0, 0, 1.0)');
  fadeGrad.addColorStop(1.0, 'rgba(0, 0, 0, 1.0)');
  sctx.fillStyle = fadeGrad;
  sctx.fillRect(minX, minY, boxW, boxH);
  sctx.globalCompositeOperation = 'source-over';
  sctx.restore();

  // Blit onto main canvas + stroke exact client forearm contour lines & rounded paw rim arc
  ctx.save();
  ctx.globalAlpha = Math.min(1, alpha);
  ctx.drawImage(scratch.canvas, 0, 0, pixW, pixH, minX, minY, boxW, boxH);

  if (armEdgeCol) {
    ctx.lineWidth = 1.65;
    ctx.lineCap = 'round';
    const startFrac = withCrease ? 0.22 : 0.18;
    for (const sgn of [-1, 1]) {
      const p0x = sx + nx * sgn * rShoulder;
      const p0y = sy + ny * sgn * rShoulder;
      const p1x = midX + nx * sgn * (rShoulder * 0.86);
      const p1y = midY + ny * sgn * (rShoulder * 0.86);
      const p2x = wx + nx * sgn * rWrist;
      const p2y = wy + ny * sgn * rWrist;

      const q0x = p0x + (p1x - p0x) * startFrac;
      const q0y = p0y + (p1y - p0y) * startFrac;
      const q1x = p1x + (p2x - p1x) * startFrac;
      const q1y = p1y + (p2y - p1y) * startFrac;
      const esx = q0x + (q1x - q0x) * startFrac;
      const esy = q0y + (q1y - q0y) * startFrac;

      const edgeGrad = ctx.createLinearGradient(esx, esy, p2x, p2y);
      edgeGrad.addColorStop(0.0, colorWithAlpha(armEdgeCol, 0.0));
      edgeGrad.addColorStop(0.28, colorWithAlpha(armEdgeCol, 0.74));
      edgeGrad.addColorStop(1.0, colorWithAlpha(armEdgeCol, 0.9));

      ctx.strokeStyle = edgeGrad;
      ctx.beginPath();
      ctx.moveTo(esx, esy);
      ctx.quadraticCurveTo(q1x, q1y, p2x, p2y);
      ctx.stroke();
    }
    const pawAng = Math.atan2(dy, dx);
    ctx.strokeStyle = colorWithAlpha(armEdgeCol, 0.92);
    ctx.beginPath();
    ctx.ellipse(px, py, pawRx, pawRy, 0, pawAng - Math.PI * 0.62, pawAng + Math.PI * 0.62);
    ctx.stroke();
  } else if (armCreaseCol && withCrease && len > 28) {
    for (const sgn of [-1, 1]) {
      const csx = sx + ux * (len * 0.18) + nx * sgn * (rShoulder * 0.86);
      const csy = sy + uy * (len * 0.18) + ny * sgn * (rShoulder * 0.86);
      const cex = sx + ux * (len * 0.74) + nx * sgn * (rWrist * 1.02);
      const cey = sy + uy * (len * 0.74) + ny * sgn * (rWrist * 1.02);
      const creaseGrad = ctx.createLinearGradient(csx, csy, cex, cey);
      creaseGrad.addColorStop(0.0, colorWithAlpha(armCreaseCol, 0.0));
      creaseGrad.addColorStop(0.24, colorWithAlpha(armCreaseCol, 0.65));
      creaseGrad.addColorStop(0.84, colorWithAlpha(armCreaseCol, 0.56));
      creaseGrad.addColorStop(1.0, colorWithAlpha(armCreaseCol, 0.0));
      ctx.strokeStyle = creaseGrad;
      ctx.lineWidth = 1.3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(csx, csy);
      ctx.lineTo(cex, cey);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Renders a user-cropped 2D arm texture directly in 2D Fishing's active cat-space coordinate frame
 * so custom-textured Skin Plaza cats hold the fishing rod, spin the reel crank, and hug catches with their own arms!
 * Returns true if the arm had a loaded custom texture and was drawn; false to fall back to native drawPlumpCatArm.
 */
export function drawCustomFishingArm2D(
  ctx: CanvasRenderingContext2D,
  engine: KuroCatEngine,
  parts: CustomCatParts2D,
  skin: CatSkinConfig,
  side: 'left' | 'right',
  sx: number,
  sy: number,
  px: number,
  py: number,
  squash = 0,
): boolean {
  const partId: 'leftArm' | 'rightArm' = side === 'left' ? 'leftArm' : 'rightArm';
  const armImg = getPartImg(parts[partId]?.croppedDataUrl);
  if (!armImg) return false;

  const raw = engine as unknown as Engine2DInternals;
  if (typeof raw.getViewportTransform !== 'function') return false;
  const { uniformScale } = raw.getViewportTransform();
  const isNativeBuiltin = !raw.customSkin;
  const isRagdollBuiltin = isNativeBuiltin && raw.catBreed === 'ragdoll';
  const resolvedSkin: ResolvedSkin = raw.customSkin || resolveCustomSkin(skin);
  const scratchScale = Math.min(2.5, Math.max(1.5, uniformScale * 1.5));
  const armEdgeCol = isNativeBuiltin
    ? isRagdollBuiltin
      ? '#5d5148'
      : null
    : resolvedSkin.pawOutlineColor || resolvedSkin.outlineColor;
  const armCreaseCol = isNativeBuiltin
    ? isRagdollBuiltin
      ? null
      : 'rgba(216, 218, 222, 0.65)'
    : resolvedSkin.armCreaseColor;

  renderPlumpCustomArm2D(ctx, partId, armImg, sx, sy, px, py, squash, true, 1.0, {
    scratchScale,
    isNativeBuiltin,
    resolvedSkin,
    hasBodyImg: Boolean(getPartImg(parts.body?.croppedDataUrl)),
    armEdgeCol,
    armCreaseCol,
  });
  return true;
}

/**
 * Renders user-cropped 2D body-part textures directly onto the live animated KuroCatEngine canvas,
 * synchronized to the spine, head tilt, neck turn (`faceTurnX`), blinking, typing paws & wagging tail!
 */
export function drawCustomParts2D(
  ctx: CanvasRenderingContext2D,
  engine: KuroCatEngine,
  parts: CustomCatParts2D,
  skin: CatSkinConfig,
  opts?: DrawCustomParts2DOptions,
): void {
  if (!hasAnyCustomParts2D(parts)) return;

  const raw = engine as unknown as Engine2DInternals;
  if (typeof raw.getViewportTransform !== 'function' || typeof raw.spinePoint !== 'function') return;

  const { offsetX, offsetY, uniformScale } = raw.getViewportTransform();
  const breath = Math.sin(raw.breathPhase || 0) * (1 + (raw.sleepAmount || 0) * 0.65);
  const squint = raw.squintAmount || 0;
  const purrShift = squint > 0.4 ? Math.sin((raw.elapsed || 0) * 22) * 0.45 * squint : 0;
  const peekP = Math.max(0, Math.min(1, raw.peekAmount || 0));

  const scruffAmt = Math.min(1, raw.scruffAmount || 0);
  const scruffSlim = scruffAmt * 0.14;
  const bellySwell = 1 + (raw.typingHunch || 0) * 0.04 + (raw.sleepAmount || 0) * 0.085 - scruffSlim;

  const headCenter = raw.spinePoint(0.24, breath);
  const hcx = headCenter.x + purrShift;
  const hcy = headCenter.y;
  const headTilt = raw.headTilt || 0;
  const basePt = raw.spinePoint(1.0, breath);
  const neckPt = raw.spinePoint(0.38, breath);
  const midTorso = raw.spinePoint(0.7, breath);

  const isNativeBuiltin = !raw.customSkin;
  const isRagdollBuiltin = isNativeBuiltin && raw.catBreed === 'ragdoll';
  const resolvedSkin: ResolvedSkin = raw.customSkin || resolveCustomSkin(skin);
  const contour = resolvedSkin.contour;
  const hwScale = isNativeBuiltin ? 1 : contour.headWidth;
  const jawSq = isNativeBuiltin ? 0 : contour.jawSquareness;
  const chubby = isNativeBuiltin ? 1 : contour.bodyChubbiness;
  const isFox = !isNativeBuiltin && contour.faceShape === 'fox';
  const isOval = !isNativeBuiltin && contour.faceShape === 'oval';
  const isYuumi = isRagdollBuiltin || (!isNativeBuiltin && contour.faceShape === 'yuumi');
  const effHwScale = isRagdollBuiltin ? 1.01 : hwScale;

  const bodyOutlineCol = isNativeBuiltin ? null : resolvedSkin.outlineColor;

  // Exact unified head + neck + torso outer silhouette matching engine/catEngine.ts:8330-8450!
  // Clipping custom body + head inside this unified spline eliminates ANY exposed dark neck gap
  // when the cat leans, tilts its head, or turns its neck!
  const buildBodyPts = (pad: number) => {
    const leftPts: Array<{ x: number; y: number }> = [];
    const rightPts: Array<{ x: number; y: number }> = [];
    for (const slice of BODY_SLICES) {
      const sp = raw.spinePoint(slice.t, breath);
      let mult = 1.0;
      if (isNativeBuiltin && !isYuumi) {
        mult = slice.t > 0.45 ? bellySwell : 1.0;
      } else if (slice.t <= 0.14) {
        mult = effHwScale * (1 + jawSq * 0.08) * (isYuumi ? 0.98 : isOval ? 0.94 : 1.0);
      } else if (slice.t <= 0.24) {
        mult = effHwScale * (1 + jawSq * 0.1) * (isYuumi ? 1.03 : isOval ? 0.96 : 1.0);
      } else if (slice.t <= 0.33) {
        mult = effHwScale * (1 + jawSq * 0.11) * (isYuumi ? 1.08 : isFox ? 0.88 : 1.0);
      } else if (slice.t <= 0.4) {
        mult = (effHwScale * 0.48 + chubby * 0.52) * (1 + jawSq * 0.08) * (isYuumi ? 1.02 : isFox ? 0.9 : 1.0);
      } else {
        mult = chubby * (slice.t > 0.45 ? bellySwell : 1) * (isYuumi && slice.t <= 0.5 ? 1.05 : 1.0);
      }
      const hw = slice.hw * mult + pad;

      if (slice.t <= 0.38) {
        const tiltW = slice.t <= 0.3 ? 1.0 : (0.42 - slice.t) / 0.12;
        const ang = headTilt * tiltW;
        const cosA = Math.cos(ang);
        const sinA = Math.sin(ang);
        const relY = sp.y - hcy;
        const lx0 = sp.x + purrShift - hw - hcx;
        const rx0 = sp.x + purrShift + hw - hcx;
        leftPts.push({ x: hcx + lx0 * cosA - relY * sinA, y: hcy + lx0 * sinA + relY * cosA });
        rightPts.push({ x: hcx + rx0 * cosA - relY * sinA, y: hcy + rx0 * sinA + relY * cosA });
      } else {
        leftPts.push({ x: sp.x + purrShift - hw, y: sp.y });
        rightPts.push({ x: sp.x + purrShift + hw, y: sp.y });
      }
    }
    return { leftPts, rightPts };
  };

  const { leftPts: uLeftPts, rightPts: uRightPts } = buildBodyPts(0.65);
  const { leftPts: exactLeftPts, rightPts: exactRightPts } = buildBodyPts(0);

  const crownRelY =
    raw.spinePoint(0.11, breath).y - hcy - (isNativeBuiltin ? 0 : jawSq * 1.5 + (isOval ? 6.0 : 0));
  const crownPt = {
    x: hcx - crownRelY * Math.sin(headTilt),
    y: hcy + crownRelY * Math.cos(headTilt),
  };

  const neckFluffPt = raw.spinePoint(0.4, breath);
  const traceUnifiedBodyPath = (beginNew = true, padded = true) => {
    const lPts = padded ? uLeftPts : exactLeftPts;
    const rPts = padded ? uRightPts : exactRightPts;
    const pad = padded ? 0.65 : 0;
    if (beginNew) ctx.beginPath();
    const crownCos = Math.cos(headTilt);
    const crownSin = Math.sin(headTilt);
    const shoulderInset = 14 * (1 - jawSq * 0.35);
    const shoulderLift = 6 * (1 - jawSq * 0.3) + (isOval ? 3 : 0);
    const crownArch = -2 + jawSq * 1.4 - (isOval ? 4 : 0) - pad;
    ctx.moveTo(
      lPts[0].x + shoulderInset * crownCos + shoulderLift * crownSin,
      lPts[0].y + shoulderInset * crownSin - shoulderLift * crownCos,
    );
    ctx.quadraticCurveTo(
      crownPt.x,
      crownPt.y + crownArch,
      rPts[0].x - shoulderInset * crownCos + shoulderLift * crownSin,
      rPts[0].y - shoulderInset * crownSin - shoulderLift * crownCos,
    );
    ctx.lineTo(rPts[0].x, rPts[0].y);
    if (isYuumi) {
      const hPt = (lx: number, ly: number) => ({
        x: hcx + lx * crownCos - ly * crownSin,
        y: hcy + lx * crownSin + ly * crownCos,
      });
      const nAng = headTilt * 0.22;
      const nCos = Math.cos(nAng);
      const nSin = Math.sin(nAng);
      const jAng = headTilt * 0.58;
      const jCos = Math.cos(jAng);
      const jSin = Math.sin(jAng);
      const nx0 = neckFluffPt.x + purrShift;
      const ny0 = neckFluffPt.y;
      const nPt = (lx: number, ly: number) => ({
        x: nx0 + lx * nCos - ly * nSin,
        y: ny0 + lx * nSin + ly * nCos,
      });
      const jPt = (lx: number, ly: number) => ({
        x: nx0 + lx * jCos - ly * jSin,
        y: ny0 + lx * jSin + ly * jCos,
      });
      const nw = 0.5 * chubby + 0.5 * effHwScale;

      ctx.quadraticCurveTo(rPts[0].x, rPts[0].y, (rPts[0].x + rPts[1].x) * 0.5, (rPts[0].y + rPts[1].y) * 0.5);
      ctx.lineTo(rPts[1].x, rPts[1].y);
      const rC1Cp = hPt(64 * effHwScale + pad, -1);
      const rC1Tip = hPt(70 * effHwScale + pad, 5.5);
      const rC1ValCp = hPt(66 * effHwScale + pad, 9.0);
      const rC1Val = hPt(61 * effHwScale + pad, 11.0);
      const rC2Cp = hPt(68 * effHwScale + pad, 13.8);
      const rC2Tip = hPt(67 * effHwScale + pad, 17.5);
      const rNeckInCp = hPt(59 * effHwScale + pad, 21.5);
      const rNeckJn = jPt(53 * nw + pad, -6.5);
      const rNF1OutCp = nPt(57.5 * nw + pad, 1.5);
      const rNF1Tip = nPt(69 * nw + pad, 6.2);
      const rNF1ValCp = nPt(63.5 * nw + pad, 9.6);
      const rNF1Val = nPt(58.5 * nw + pad, 11.8);
      const rNF2OutCp = nPt(65.0 * nw + pad, 14.0);
      const rNF2Tip = nPt(64.5 * nw + pad, 17.2);
      const rNF2InCp = nPt(58.5 * nw + pad, 20.8);
      ctx.quadraticCurveTo(rC1Cp.x, rC1Cp.y, rC1Tip.x, rC1Tip.y);
      ctx.quadraticCurveTo(rC1ValCp.x, rC1ValCp.y, rC1Val.x, rC1Val.y);
      ctx.quadraticCurveTo(rC2Cp.x, rC2Cp.y, rC2Tip.x, rC2Tip.y);
      ctx.quadraticCurveTo(rNeckInCp.x, rNeckInCp.y, rNeckJn.x, rNeckJn.y);
      ctx.quadraticCurveTo(rNF1OutCp.x, rNF1OutCp.y, rNF1Tip.x, rNF1Tip.y);
      ctx.quadraticCurveTo(rNF1ValCp.x, rNF1ValCp.y, rNF1Val.x, rNF1Val.y);
      ctx.quadraticCurveTo(rNF2OutCp.x, rNF2OutCp.y, rNF2Tip.x, rNF2Tip.y);
      ctx.quadraticCurveTo(rNF2InCp.x, rNF2InCp.y, (rPts[4].x + rPts[5].x) * 0.5, (rPts[4].y + rPts[5].y) * 0.5);
      for (let i = 5; i < rPts.length - 1; i++) {
        const p0 = rPts[i];
        const p1 = rPts[i + 1];
        ctx.quadraticCurveTo(p0.x, p0.y, (p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5);
      }
      ctx.lineTo(rPts[rPts.length - 1].x, rPts[rPts.length - 1].y);
      ctx.quadraticCurveTo(basePt.x + purrShift, basePt.y + 6 + pad, lPts[lPts.length - 1].x, lPts[lPts.length - 1].y);
      for (let i = lPts.length - 1; i >= 5; i--) {
        const p0 = lPts[i];
        const p1 = lPts[i - 1];
        ctx.quadraticCurveTo(p0.x, p0.y, (p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5);
      }
      const lNF2InCp = nPt(-(58.5 * nw + pad), 20.8);
      const lNF2Tip = nPt(-(64.5 * nw + pad), 17.2);
      const lNF2OutCp = nPt(-(65.0 * nw + pad), 14.0);
      const lNF1Val = nPt(-(58.5 * nw + pad), 11.8);
      const lNF1ValCp = nPt(-(63.5 * nw + pad), 9.6);
      const lNF1Tip = nPt(-(69 * nw + pad), 6.2);
      const lNF1OutCp = nPt(-(57.5 * nw + pad), 1.5);
      const lNeckJn = jPt(-(53 * nw + pad), -6.5);
      const lNeckInCp = hPt(-(59 * effHwScale + pad), 21.5);
      const lC2Tip = hPt(-(67 * effHwScale + pad), 17.5);
      const lC2Cp = hPt(-(68 * effHwScale + pad), 13.8);
      const lC1Val = hPt(-(61 * effHwScale + pad), 11.0);
      const lC1ValCp = hPt(-(66 * effHwScale + pad), 9.0);
      const lC1Tip = hPt(-(70 * effHwScale + pad), 5.5);
      const lC1Cp = hPt(-(64 * effHwScale + pad), -1);
      ctx.quadraticCurveTo(lNF2InCp.x, lNF2InCp.y, lNF2Tip.x, lNF2Tip.y);
      ctx.quadraticCurveTo(lNF2OutCp.x, lNF2OutCp.y, lNF1Val.x, lNF1Val.y);
      ctx.quadraticCurveTo(lNF1ValCp.x, lNF1ValCp.y, lNF1Tip.x, lNF1Tip.y);
      ctx.quadraticCurveTo(lNF1OutCp.x, lNF1OutCp.y, lNeckJn.x, lNeckJn.y);
      ctx.quadraticCurveTo(lNeckInCp.x, lNeckInCp.y, lC2Tip.x, lC2Tip.y);
      ctx.quadraticCurveTo(lC2Cp.x, lC2Cp.y, lC1Val.x, lC1Val.y);
      ctx.quadraticCurveTo(lC1ValCp.x, lC1ValCp.y, lC1Tip.x, lC1Tip.y);
      ctx.quadraticCurveTo(lC1Cp.x, lC1Cp.y, lPts[1].x, lPts[1].y);
      ctx.quadraticCurveTo(lPts[1].x, lPts[1].y, (lPts[1].x + lPts[0].x) * 0.5, (lPts[1].y + lPts[0].y) * 0.5);
      ctx.lineTo(lPts[0].x, lPts[0].y);
      ctx.closePath();
      return;
    }
    for (let i = 0; i < rPts.length - 1; i++) {
      const p0 = rPts[i];
      const p1 = rPts[i + 1];
      if (jawSq > 0.35 && i <= 2) {
        const k = 0.5 + jawSq * 0.36;
        ctx.quadraticCurveTo(p0.x, p0.y, p0.x + (p1.x - p0.x) * k, p0.y + (p1.y - p0.y) * k);
      } else {
        ctx.quadraticCurveTo(p0.x, p0.y, (p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5);
      }
    }
    ctx.lineTo(rPts[rPts.length - 1].x, rPts[rPts.length - 1].y);
    ctx.quadraticCurveTo(
      basePt.x + purrShift,
      basePt.y + 6 + pad,
      lPts[lPts.length - 1].x,
      lPts[lPts.length - 1].y,
    );
    for (let i = lPts.length - 1; i > 0; i--) {
      const p0 = lPts[i];
      const p1 = lPts[i - 1];
      if (jawSq > 0.35 && i <= 3) {
        const k = 0.5 + jawSq * 0.36;
        ctx.quadraticCurveTo(p0.x, p0.y, p0.x + (p1.x - p0.x) * k, p0.y + (p1.y - p0.y) * k);
      } else {
        ctx.quadraticCurveTo(p0.x, p0.y, (p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5);
      }
    }
    ctx.lineTo(lPts[0].x, lPts[0].y);
    ctx.closePath();
  };

  /**
   * Clips strictly OUTSIDE the cat's unified body silhouette (even-odd rule) so Layer-2 parts
   * (Tail & Hind Legs) ALWAYS emerge cleanly from BEHIND the hip/belly — matching engine/catEngine.ts
   * Layer 2 behind Layer 3 even when the user did not replace the body texture!
   */
  const clipOutsideUnifiedBody = () => {
    ctx.beginPath();
    ctx.rect(-320, -320, 1280, 1280);
    traceUnifiedBodyPath(false, Boolean(bodyOutlineCol));
    ctx.clip('evenodd');
  };

  const inCatSpace = Boolean(opts?.inCatSpace);
  const skipArms = Boolean(opts?.skipArms);
  const skipOverlays = Boolean(opts?.skipOverlays);

  ctx.save();
  if (!inCatSpace) {
    ctx.translate(offsetX, offsetY);
    ctx.scale(uniformScale, uniformScale);

    // Inner save for cat-space peekTransform so Layer 4.8 peek paws & Layer 5 key bubbles can draw cleanly outside!
    ctx.save();
    if (peekP > 0.004 && raw.peekTransform) {
      const { tx, ty, rot, pivotX, pivotY } = raw.peekTransform;
      ctx.translate(pivotX + tx, pivotY + ty);
      ctx.rotate(rot);
      ctx.translate(-pivotX, -pivotY);
    }
  }

  // 1) Custom Tail (clipped strictly BEHIND the hip via even-odd clip; bend-proof convex-capsule ribbon
  // along exact recovered engine Bezier — 100% gap-free on BOTH sides & exact client thickness/outline!)
  const tailDataUrl = parts.tail?.croppedDataUrl;
  const tailImg = getPartImg(tailDataUrl);
  if (tailImg && tailDataUrl && peekP < 0.55) {
    const ribbon = getStraightTailRibbon(tailDataUrl, tailImg);
    if (ribbon) {
      const hipRight = raw.spinePoint(0.84, 0);
      const startX = hipRight.x + 56;
      const startY = hipRight.y - 2 + (raw.sleepAmount || 0) * 14;
      const { curvePts, p0, cp1, cp2, p3, tipAngle } = sampleExactTailCurve(
        startX,
        startY,
        raw.liveTailCurvePts,
        28,
      );
      const isFluffy = isNativeBuiltin ? isRagdollBuiltin : Boolean(resolvedSkin.tailFluffy);
      const tailOutlineCol = isNativeBuiltin ? (isRagdollBuiltin ? '#4e4239' : null) : resolvedSkin.outlineColor;
      const exactTailW = isRagdollBuiltin ? 20.2 : isFluffy ? 20.0 : 16.0;
      const tailHalfW = exactTailW * 0.5 + 0.35;

      ctx.save();
      clipOutsideUnifiedBody();
      if (peekP > 0.02) ctx.globalAlpha = Math.max(0, 1 - peekP * 1.9);

      // Exact native tail outer outline stroke (engine/catEngine.ts:5356-5361 & 5454-5459)
      if (tailOutlineCol) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = tailOutlineCol;
        ctx.lineWidth = exactTailW + 3.4;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.bezierCurveTo(cp1.x, cp1.y, cp2.x, cp2.y, p3.x, p3.y);
        ctx.stroke();
        ctx.restore();
      }

      const segCount = curvePts.length - 1;
      for (let i = 0; i < segCount; i++) {
        const a = curvePts[i];
        const b = curvePts[i + 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const segLen = Math.hypot(dx, dy);
        if (segLen < 0.05) continue;
        const ang = Math.atan2(dy, dx);
        const srcX0 = Math.max(0, Math.floor((i / segCount) * ribbon.width) - 2);
        const srcX1 = Math.min(ribbon.width, Math.ceil(((i + 1) / segCount) * ribbon.width) + 2);
        const srcW = Math.max(1, srcX1 - srcX0);

        ctx.save();
        ctx.translate(a.x, a.y);
        ctx.rotate(ang);
        ctx.beginPath();
        traceRoundRectPath(ctx, -tailHalfW, -tailHalfW, segLen + tailHalfW * 2, tailHalfW * 2, tailHalfW);
        ctx.clip();
        ctx.drawImage(
          ribbon,
          srcX0,
          0,
          srcW,
          ribbon.height,
          -tailHalfW - 0.5,
          -tailHalfW - 0.5,
          segLen + tailHalfW * 2 + 1,
          tailHalfW * 2 + 1,
        );
        ctx.restore();
      }

      // Fluffy tip cap coverage (exact client dimensions for fluffy breeds like ragdoll)
      if (isFluffy) {
        const tip = curvePts[curvePts.length - 1];
        const smoothR = Math.max(0, Math.min(1, raw.catTail?.reach ?? 0));
        const tipSquash = (raw.catTail?.impactSquash ?? 0) * smoothR * smoothR * (3 - 2 * smoothR);
        const tipRx = (isRagdollBuiltin ? 12.2 : 11.8) * (1 + tipSquash * 0.14);
        const tipRy = (isRagdollBuiltin ? 10.6 : 10.2) * (1 - tipSquash * 0.1);
        ctx.save();
        ctx.translate(tip.x + Math.cos(tipAngle) * 1.2, tip.y + Math.sin(tipAngle) * 1.2);
        ctx.rotate(tipAngle);
        ctx.beginPath();
        ctx.ellipse(0, 0, tipRx, tipRy, 0, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(ribbon, ribbon.width - 28, 0, 28, ribbon.height, -tipRx - 1, -tipRy - 1, (tipRx + 1) * 2, (tipRy + 1) * 2);
        ctx.restore();
      }
      ctx.restore();
    }
  }

  // 2) Custom Hind Legs (clipped strictly BEHIND the belly via even-odd clip; exact client radii & outline!)
  const hindImg = getPartImg(parts.hindLegs?.croppedDataUrl);
  if (hindImg && peekP < 0.45) {
    const drop = scruffAmt * 12;
    const sway = scruffAmt * (raw.scruffSwing || 0) * 14;
    const rot = scruffAmt * (raw.scruffSwing || 0) * 0.24;
    const sx = 1 - scruffAmt * 0.14;
    const sy = 1 + scruffAmt * 0.24;
    const hindOutlineCol = isNativeBuiltin
      ? isRagdollBuiltin
        ? '#5d5148'
        : null
      : resolvedSkin.pawOutlineColor || resolvedSkin.outlineColor;
    const feet: Array<{ x: number; y: number; rx: number; ry: number; side: -1 | 1 }> = [
      { x: basePt.x - 42 + sway, y: basePt.y - 3 + drop, rx: 14.8 * sx, ry: 11.8 * sy, side: -1 },
      { x: basePt.x + 32 + sway, y: basePt.y - 1 + drop, rx: 15.3 * sx, ry: 11.8 * sy, side: 1 },
    ];
    ctx.save();
    clipOutsideUnifiedBody();
    for (const f of feet) {
      ctx.save();
      ctx.translate(f.x, f.y);
      ctx.rotate(rot);
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(0, 0, f.rx, f.ry, 0, 0, Math.PI * 2);
      ctx.clip();
      const spec = CAT_PART_2D_SPECS.hindLegs;
      const expUnit = getPartExportUnitScale('hindLegs');
      const fullW = spec.exportW / expUnit;
      const fullH = spec.exportH / expUnit;
      ctx.drawImage(hindImg, -fullW / 2 - f.side * 34, -fullH / 2, fullW, fullH);
      ctx.restore();

      if (hindOutlineCol) {
        ctx.strokeStyle = hindOutlineCol;
        ctx.lineWidth = 1.85;
        ctx.beginPath();
        ctx.ellipse(0, 0, f.rx - 0.3, f.ry - 0.3, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  const bodyImg = getPartImg(parts.body?.croppedDataUrl);
  const earsImg = getPartImg(parts.ears?.croppedDataUrl);
  const headImg = getPartImg(parts.head?.croppedDataUrl);

  // 3) Unified Body + Seamless Neck Transition + Custom Head (drawn BEFORE ears, matching engine/catEngine.ts!)
  if ((bodyImg && peekP < 0.65) || headImg) {
    ctx.save();
    traceUnifiedBodyPath(true, true);
    ctx.clip();

    // 3a) Custom Body — shears smoothly along live spine and extends upward into the neck bleed zone
    // so tilting/turning the neck NEVER exposes a gap of the underlying preset fur!
    if (bodyImg && peekP < 0.65) {
      ctx.save();
      if (!headImg) {
        // User customized ONLY body (kept default head): cleanly follow tilted neck slice 3
        const nL = uLeftPts[3];
        const nR = uRightPts[3];
        const nMidX = (nL.x + nR.x) * 0.5;
        const nMidY = (nL.y + nR.y) * 0.5 - 5;
        ctx.beginPath();
        ctx.moveTo(nL.x - 90, nL.y);
        ctx.lineTo(nL.x, nL.y);
        ctx.quadraticCurveTo(nMidX, nMidY, nR.x, nR.y);
        ctx.lineTo(nR.x + 90, nR.y);
        ctx.lineTo(nR.x + 110, basePt.y + 80);
        ctx.lineTo(nL.x - 110, basePt.y + 80);
        ctx.closePath();
        ctx.clip();
      }

      const shearC = (neckPt.x - midTorso.x) / Math.min(-1, neckPt.y - midTorso.y);
      ctx.translate(midTorso.x + purrShift, midTorso.y - 8);
      ctx.transform(1, 0, shearC, 1, 0, 0);
      drawCroppedTextureInSpace(ctx, 'body', bodyImg, 0, 0, chubby * bellySwell * (isYuumi ? 1.14 : 1.06), 1.1);
      ctx.restore();
    }

    // 3b) Custom Head — outer silhouette (including yuumi cheek tufts & oval crown) is already clipped
    // by traceUnifiedBodyPath above; only clip the lower chin/neck seam so the head photo covers 100%
    // of the face & cheek fluff without spilling onto the neck tufts or torso below!
    if (headImg) {
      ctx.save();
      ctx.translate(hcx, hcy);
      ctx.rotate(headTilt);
      ctx.scale(effHwScale * (1 + jawSq * 0.08), isOval ? 1.05 : 1.0);
      const chinSideY = isYuumi ? 29.2 : bodyImg ? 35.5 : 32.5;
      const chinMidY = isYuumi ? 37.5 : bodyImg ? 42.5 : 38.5;
      ctx.beginPath();
      ctx.moveTo(-150, -120);
      ctx.lineTo(150, -120);
      ctx.lineTo(150, chinSideY);
      ctx.lineTo(54, chinSideY);
      ctx.quadraticCurveTo(0, chinMidY, -54, chinSideY);
      ctx.lineTo(-150, chinSideY);
      ctx.closePath();
      ctx.clip();
      const turnShiftX = Math.max(-7, Math.min(7, (raw.faceTurnX || 0) * 0.38));
      // Outer-fringe bleed pass: seamlessly extends edge fur color into wide yuumi cheek tufts /
      // oval crown even for tightly-cropped legacy head PNGs, without disturbing center face or erased regions.
      ctx.save();
      ctx.beginPath();
      ctx.rect(-150, -120, 300, 220);
      ctx.moveTo(turnShiftX + 50, 0);
      ctx.ellipse(turnShiftX, 0, 50, 27, 0, 0, Math.PI * 2);
      ctx.clip('evenodd');
      drawCroppedTextureInSpace(ctx, 'head', headImg, turnShiftX * 0.45, 0, isYuumi ? 1.28 : 1.14, 1.14);
      ctx.restore();
      drawCroppedTextureInSpace(ctx, 'head', headImg, turnShiftX, 0, 1.0, 1.0);
      ctx.restore();
    }

    ctx.restore(); // end unified body silhouette clip

    // Re-stroke exact client body outline over customized silhouette so cartoon rim never fades
    if (bodyOutlineCol) {
      ctx.save();
      traceUnifiedBodyPath(true, false);
      ctx.strokeStyle = bodyOutlineCol;
      ctx.lineWidth = 1.8;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
    }
  }

  // 4) Custom Ears (drawn AFTER body/head & BEFORE eyes, using 1:1 exact client traceClientEarPath!)
  const earPerkVal = raw.earPerkSpring?.x ?? 0;
  const airplaneDropVal = Math.max(0, -earPerkVal) * 11;
  if (earsImg) {
    ctx.save();
    ctx.translate(hcx, hcy);
    ctx.rotate(headTilt);

    const earShape = isNativeBuiltin ? 'cat' : contour.earShape || 'cat';
    const earScale = isNativeBuiltin ? 1 : contour.earScale ?? 1;
    const earSpacing = isNativeBuiltin ? 1 : contour.earSpacing ?? 1;
    const earTilt = isNativeBuiltin ? 0 : contour.earTilt ?? 0;
    const airplaneSpread = Math.max(0, -earPerkVal) * 6;
    const earMountX =
      (33 * (0.45 + 0.55 * hwScale) + jawSq * 5 + (earShape === 'floppy' ? 6.5 : earShape === 'folded' ? 3.5 : 0)) *
      earSpacing;
    const earMountY =
      -28 - jawSq * 2.5 - (isOval ? 3.5 : 0) + (earShape === 'floppy' ? 11.5 : earShape === 'folded' ? 5.5 : 0);

    const nowEar = performance.now();
    const earAct = raw.idleAct;
    const earActU =
      earAct && earAct.kind === 'ear' ? Math.max(0, Math.min(1, (nowEar - earAct.t0) / earAct.dur)) : 0;
    const lFlick =
      earAct && earAct.kind === 'ear' && earAct.side === -1 ? Math.sin(earActU * Math.PI * 3) * 0.24 * (1 - earActU) : 0;
    const rFlick =
      earAct && earAct.kind === 'ear' && earAct.side === 1 ? Math.sin(earActU * Math.PI * 3) * 0.24 * (1 - earActU) : 0;
    const lTwitch = Math.sin((raw.earTwitchLeft || 0) * Math.PI) * 0.12 + lFlick + (raw.groomEarPressLeft || 0) * 0.44;
    const rTwitch = Math.sin((raw.earTwitchRight || 0) * Math.PI) * 0.12 + rFlick + (raw.groomEarPressRight || 0) * 0.44;

    const earOutlineCol = isNativeBuiltin ? (isRagdollBuiltin ? '#473c34' : null) : resolvedSkin.outlineColor;
    const spec = CAT_PART_2D_SPECS.ears;
    const expUnit = getPartExportUnitScale('ears');
    const fullW = spec.exportW / expUnit;
    const fullH = spec.exportH / expUnit;
    const texScaleX = earShape === 'wide' ? 1.24 : 1.0;
    const texScaleY = earShape === 'tall' ? 1.36 : earShape === 'floppy' ? 1.5 : 1.0;
    const texOffY = earShape === 'floppy' ? 12 : earShape === 'tall' ? -6 : 0;

    for (const [sideSign, twitch] of [
      [-1, lTwitch],
      [1, rTwitch],
    ] as const) {
      ctx.save();
      ctx.translate(sideSign * (earMountX + airplaneSpread) + (raw.faceTurnX || 0) * 0.18, earMountY + airplaneDropVal);
      const baseEarRot =
        earShape === 'wide' ? 0.28 : earShape === 'folded' ? 0.34 : earShape === 'floppy' ? 0.14 : 0.08;
      ctx.rotate(sideSign * (baseEarRot + earTilt - earPerkVal + twitch));
      ctx.scale(earScale, earScale);

      ctx.save();
      traceClientEarPath(ctx, earShape, sideSign, false);
      ctx.clip();
      const dw = fullW * texScaleX;
      const dh = fullH * texScaleY;
      ctx.drawImage(earsImg, -dw / 2 - sideSign * 34 * texScaleX, -dh / 2 - 2 * texScaleY + texOffY, dw, dh);
      ctx.restore();

      // Exact open outer ear rim stroke (zero bottom skull seam — engine/catEngine.ts:5797-5807 & 8783-8789)
      if (earOutlineCol) {
        ctx.strokeStyle = earOutlineCol;
        ctx.lineWidth = 1.85 / Math.max(0.7, earScale);
        ctx.lineCap = 'round';
        traceClientEarPath(ctx, earShape, sideSign, true);
        ctx.stroke();
      }
      if (earShape === 'folded') {
        ctx.strokeStyle = earOutlineCol || 'rgba(0, 0, 0, 0.24)';
        ctx.lineWidth = 1.4 / Math.max(0.7, earScale);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(sideSign * -8, 1);
        ctx.quadraticCurveTo(sideSign * 4, -3, sideSign * 14, 5);
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  // 5) 100% Native KuroCat Dynamic Face & Full Micro-Expressions on top of Custom Head / Airplane Ears!
  ctx.save();
  ctx.translate(hcx, hcy);
  ctx.rotate(headTilt);
  // Eyes are strictly RGB-colored (no custom image upload), so we invoke the engine's exact native
  // drawCustomEyes & drawYawnOrLickMouth — preserving EVERY micro-expression (dizzy spirals, boop
  // cross-eye, happy ^ ^ eyes, angry slant lids, slow blink, gaze, yawn mouth, lick tongue, blush & whiskers)!
  if (headImg) {
    const s = resolvedSkin;
    const wShift = (raw.faceTurnX || 0) * 0.72;

    // Blush (petting / chin scratch / kneading / treat bliss / permanent blush)
    const blushFloor = contour.blushAlways ? 0.62 : 0;
    const customBlushAmt = Math.max(
      blushFloor,
      squint,
      (raw.chinAmount || 0) * 1.15,
      (raw.kneadAmount || 0) * 0.85,
      (raw.treatBlissAmt || 0) * 1.25,
    );
    const blushX = 30 * (0.55 + 0.45 * contour.eyeSpacing);
    const blushY = 13 + contour.eyeOffsetY * 6.0;
    const bScale = contour.blushScale;
    if (s.blushColor && customBlushAmt > 0.12) {
      ctx.save();
      ctx.globalAlpha = 0.42 * Math.min(1.25, customBlushAmt);
      ctx.fillStyle = s.blushColor;
      ctx.beginPath();
      ctx.ellipse(wShift - blushX, blushY, 8.5 * bScale, 4.6 * bScale, -0.08, 0, Math.PI * 2);
      ctx.ellipse(wShift + blushX, blushY, 8.5 * bScale, 4.6 * bScale, 0.08, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else if ((raw.chinAmount || 0) > 0.2 || (raw.treatBlissAmt || 0) > 0.16 || contour.blushAlways) {
      ctx.save();
      ctx.globalAlpha = Math.max(
        contour.blushAlways ? 0.28 : 0,
        0.24 * (raw.chinAmount || 0),
        0.34 * (raw.treatBlissAmt || 0),
      );
      ctx.fillStyle = '#ffa8ba';
      ctx.beginPath();
      ctx.ellipse(wShift - blushX, blushY + 1, 7.5 * bScale, 4.0 * bScale, -0.08, 0, Math.PI * 2);
      ctx.ellipse(wShift + blushX, blushY + 1, 7.5 * bScale, 4.0 * bScale, 0.08, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Nose (all native shapes + boop/yawn nose wiggle)
    const customMouthOpen = Math.max(raw.yawnAmount || 0, raw.tailYowlAmount || 0);
    const customNoseWiggleY =
      -1.4 * (raw.boopCrossEye || 0) - 1.3 * Math.max(raw.yawnAmount || 0, (raw.tailYowlAmount || 0) * 0.85);
    const noseBaseY = 11.4 + contour.noseOffsetY * 7.0 + customNoseWiggleY;
    const nScale = contour.noseScale;
    if (s.noseColor && contour.noseShape !== 'none') {
      ctx.save();
      ctx.translate(wShift, noseBaseY);
      ctx.scale(nScale, nScale);
      ctx.fillStyle = s.noseColor;
      ctx.beginPath();
      if (contour.noseShape === 'round') {
        ctx.ellipse(0, 0, 4.3, 3.3, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.32)';
        ctx.beginPath();
        ctx.ellipse(-1.2, -1.0, 1.3, 0.8, -0.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (contour.noseShape === 'wide') {
        ctx.moveTo(-6.2, -1.8);
        ctx.quadraticCurveTo(0, -3.2, 6.2, -1.8);
        ctx.quadraticCurveTo(5.2, 2.8, 0, 3.4);
        ctx.quadraticCurveTo(-5.2, 2.8, -6.2, -1.8);
        ctx.closePath();
        ctx.fill();
      } else if (contour.noseShape === 'small') {
        ctx.ellipse(0, 0, 2.6, 2.0, 0, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.moveTo(-4.1, -1.8);
        ctx.quadraticCurveTo(0, -2.9, 4.1, -1.8);
        ctx.quadraticCurveTo(3.2, 2.4, 0, 2.9);
        ctx.quadraticCurveTo(-3.2, 2.4, -4.1, -1.8);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    // Mouth (w / smile / flat / blep) + exact native yawn / lick tongue mouth!
    const mouthBaseY = 16.6 + contour.mouthOffsetY * 7.0;
    const mScale = contour.mouthScale;
    if (s.mouthColor && contour.mouthShape !== 'none' && customMouthOpen < 0.12) {
      ctx.save();
      ctx.globalAlpha = 1 - customMouthOpen / 0.12;
      ctx.translate(wShift, mouthBaseY);
      ctx.scale(mScale, mScale);
      ctx.strokeStyle = s.mouthColor;
      ctx.lineWidth = 1.35 / Math.max(0.75, Math.sqrt(mScale));
      ctx.lineCap = 'round';
      if (contour.mouthShape === 'smile') {
        ctx.beginPath();
        ctx.moveTo(-6.2, -0.5);
        ctx.quadraticCurveTo(0, 4.6, 6.2, -0.5);
        ctx.stroke();
      } else if (contour.mouthShape === 'flat') {
        ctx.beginPath();
        ctx.moveTo(-5.8, 0.6);
        ctx.quadraticCurveTo(0, 0.2, 5.8, 0.6);
        ctx.stroke();
      } else {
        if (contour.mouthShape === 'blep') {
          ctx.fillStyle = '#f489a0';
          ctx.beginPath();
          ctx.moveTo(-2.7, 0.6);
          ctx.bezierCurveTo(-3.0, 5.6, 3.0, 5.6, 2.7, 0.6);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = '#d4667e';
          ctx.lineWidth = 0.9;
          ctx.stroke();
          ctx.strokeStyle = s.mouthColor;
          ctx.lineWidth = 1.35 / Math.max(0.75, Math.sqrt(mScale));
        }
        ctx.beginPath();
        ctx.moveTo(-5.8, 0.0);
        ctx.quadraticCurveTo(-2.9, 3.0, 0, -0.2);
        ctx.quadraticCurveTo(2.9, 3.0, 5.8, 0.0);
        ctx.stroke();
      }
      ctx.restore();
    }
    raw.drawYawnOrLickMouth?.(ctx, wShift, s.mouthColor || s.outlineColor || '#3a232b');

    // Whiskers (perspective-shortened with faceTurnX)
    if (contour.whiskerLength > 0.01) {
      const whiskerAnchorX = 34 * (0.55 + 0.45 * hwScale);
      ctx.strokeStyle = s.whiskerColor;
      ctx.lineWidth = 1.1;
      ctx.lineCap = 'round';
      const leftLen = Math.max(8, 12 - (raw.faceTurnX || 0) * 0.55) * contour.whiskerLength;
      const rightLen = Math.max(8, 12 + (raw.faceTurnX || 0) * 0.55) * contour.whiskerLength;
      for (let i = 0; i < 3; i++) {
        const wy = 16 + i * 5.0;
        const slant = (2.0 + i * 1.1) * Math.min(1.25, contour.whiskerLength);
        ctx.beginPath();
        ctx.moveTo(-whiskerAnchorX + wShift, wy);
        ctx.lineTo(-whiskerAnchorX + wShift - leftLen, wy + slant);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(whiskerAnchorX + wShift, wy);
        ctx.lineTo(whiskerAnchorX + wShift + rightLen, wy + slant);
        ctx.stroke();
      }
    }

    // Exact native RGB eyes & ALL micro-expressions (dizzy spirals, boop cross-eye, happy ^ ^,
    // grumpy slant lids, sleep, slow blink, gaze, catchlights, heterochromia)!
    if (isNativeBuiltin && typeof raw.drawEyes === 'function') {
      raw.drawEyes(ctx, wShift, -1);
    } else {
      raw.drawCustomEyes?.(ctx, s, wShift, -1 + contour.eyeOffsetY * 11.0);
    }
  } else if (earsImg && airplaneDropVal > 2.2) {
    // Keep eyes cleanly on top of dropped custom airplane ears even when head is un-customized
    const wShift = (raw.faceTurnX || 0) * 0.72;
    if (isNativeBuiltin && typeof raw.drawEyes === 'function') {
      raw.drawEyes(ctx, wShift, -1);
    } else {
      raw.drawCustomEyes?.(ctx, resolvedSkin, wShift, -1 + contour.eyeOffsetY * 11.0);
    }
  }

  ctx.restore(); // end head-space

  // 6) Custom Left & Right Arms — 1:1 exact client shapes from engine/catEngine.ts:7645-8005 & 9280-9626:
  //    - Active / mouse / supporting arm: tapered bowed shaft + bulbous rounded mitten paw + soft shoulder melt + contour lines
  //    - Seated idle front leg: exact curved outer & tapered inner leg silhouette + rounded bottom paw + top shoulder melt + 4-line leg strokes
  //    - Bent curled chest arm: articulated shoulder -> elbow -> bulbous curled paw dome + soft shoulder melt + curved contour arc
  if (!skipArms && peekP < 0.45) {
    const scratchScale = Math.min(2.5, Math.max(1.5, uniformScale * 1.5));
    const armEdgeCol = isNativeBuiltin
      ? isRagdollBuiltin
        ? '#5d5148'
        : null
      : resolvedSkin.pawOutlineColor || resolvedSkin.outlineColor;
    const armCreaseCol = isNativeBuiltin
      ? isRagdollBuiltin
        ? null
        : 'rgba(216, 218, 222, 0.65)'
      : resolvedSkin.armCreaseColor;
    const legLineCol = isNativeBuiltin
      ? isRagdollBuiltin
        ? 'rgba(93, 81, 72, 0.68)'
        : 'rgba(210, 212, 216, 0.64)'
      : resolvedSkin.legLineColor;

    const drawExactPlumpCustomArm = (
      partId: 'leftArm' | 'rightArm',
      armImg: HTMLImageElement,
      sxIn: number,
      sy: number,
      px: number,
      py: number,
      squash: number,
      withCrease: boolean,
      alpha: number,
    ) => {
      renderPlumpCustomArm2D(ctx, partId, armImg, sxIn, sy, px, py, squash, withCrease, alpha, {
        scratchScale,
        isNativeBuiltin,
        resolvedSkin,
        hasBodyImg: Boolean(bodyImg),
        armEdgeCol,
        armCreaseCol,
      });
    };

    const drawArmPart = (partId: 'leftArm' | 'rightArm', paw: PawLike | undefined) => {
      const armImg = getPartImg(parts[partId]?.croppedDataUrl);
      if (!armImg || !paw) return;
      const sign = partId === 'leftArm' ? -1 : 1;

      // 6a) Seated idle vertical front leg OR planted diagonal supporting right leg while left paw holds mouse!
      if (paw.idleWeight > 0.05) {
        if (paw.side === 'right' && raw.leftPaw?.mode === 'mouse' && typeof raw.getLiveShoulder === 'function') {
          const sh = raw.getLiveShoulder(paw, breath);
          drawExactPlumpCustomArm(partId, armImg, sh.x, sh.y + 4, basePt.x + 30, basePt.y - 2, 0, true, paw.idleWeight);
        } else {
          // 1:1 exact seated front leg silhouette from engine/catEngine.ts:7948-8003 & 9605-9626
          const topSp = raw.spinePoint(0.66, breath);
          const midSp = raw.spinePoint(0.84, breath);
          const botSp = raw.spinePoint(1.0, breath);
          const outerTopX = topSp.x + sign * 41;
          const outerBotX = botSp.x + sign * 35;
          const innerTopX = topSp.x + sign * 6.5;
          const innerBotX = botSp.x + sign * 9.5;
          const pawCx = botSp.x + sign * 22;
          const pawCy = botSp.y - 4;
          const legH = Math.max(40, Math.hypot(botSp.x - topSp.x, botSp.y - topSp.y));

          const minX = Math.floor(Math.min(outerTopX, outerBotX, innerTopX, innerBotX, pawCx - 16) - 10);
          const minY = Math.floor(topSp.y - 12);
          const maxX = Math.ceil(Math.max(outerTopX, outerBotX, innerTopX, innerBotX, pawCx + 16) + 10);
          const maxY = Math.ceil(botSp.y + 16);
          const boxW = Math.max(2, maxX - minX);
          const boxH = Math.max(2, maxY - minY);
          const pixW = Math.ceil(boxW * scratchScale);
          const pixH = Math.ceil(boxH * scratchScale);
          const scratch = getArmScratch(pixW, pixH);
          if (scratch) {
            const sctx = scratch.ctx;
            const legAng = Math.atan2(botSp.y - topSp.y, botSp.x - topSp.x) - Math.PI / 2;
            const legTopCx = (outerTopX + innerTopX) * 0.5;
            const texScaleY = (legH + 14) / 75;
            const drawSeatedTex = () => {
              sctx.save();
              sctx.translate(legTopCx, topSp.y);
              sctx.rotate(legAng);
              drawCroppedTextureInSpace(sctx, partId, armImg, 0, -2 + 35 * texScaleY, 1.38, texScaleY);
              sctx.restore();
            };

            sctx.save();
            sctx.setTransform(scratchScale, 0, 0, scratchScale, -minX * scratchScale, -minY * scratchScale);

            // Curved tapered seated leg shaft
            sctx.save();
            sctx.beginPath();
            sctx.moveTo(outerTopX, topSp.y);
            sctx.quadraticCurveTo(midSp.x + sign * 41, midSp.y, outerBotX, botSp.y - 1);
            sctx.quadraticCurveTo(pawCx, botSp.y + 6.5, innerBotX, botSp.y - 1);
            sctx.lineTo(innerTopX, topSp.y + 8);
            sctx.closePath();
            sctx.clip();
            drawSeatedTex();
            sctx.restore();

            // Rounded seated paw bottom
            sctx.save();
            sctx.beginPath();
            sctx.ellipse(pawCx, pawCy, 13.6, 9.6, 0, 0, Math.PI * 2);
            sctx.clip();
            drawSeatedTex();
            sctx.restore();

            // Soft top chest melt (zero pill/capsule top seam!)
            sctx.globalCompositeOperation = 'destination-in';
            const fadeGrad = sctx.createLinearGradient(topSp.x, topSp.y, botSp.x, botSp.y);
            fadeGrad.addColorStop(0.0, 'rgba(0, 0, 0, 0.0)');
            fadeGrad.addColorStop(0.22, 'rgba(0, 0, 0, 1.0)');
            fadeGrad.addColorStop(1.0, 'rgba(0, 0, 0, 1.0)');
            sctx.fillStyle = fadeGrad;
            sctx.fillRect(minX, minY, boxW, boxH);
            sctx.globalCompositeOperation = 'source-over';
            sctx.restore();

            ctx.save();
            ctx.globalAlpha = paw.idleWeight;
            ctx.drawImage(scratch.canvas, 0, 0, pixW, pixH, minX, minY, boxW, boxH);

            // Exact native seated leg outer curve & inner V-gap line (engine/catEngine.ts:7975-8002)
            const lineGrad = ctx.createLinearGradient(topSp.x, topSp.y, botSp.x, botSp.y);
            lineGrad.addColorStop(0.0, colorWithAlpha(legLineCol, 0.0));
            lineGrad.addColorStop(0.18, colorWithAlpha(legLineCol, 0.64));
            lineGrad.addColorStop(0.92, colorWithAlpha(legLineCol, 0.66));
            lineGrad.addColorStop(1.0, colorWithAlpha(legLineCol, 0.26));
            ctx.strokeStyle = lineGrad;
            ctx.lineWidth = isRagdollBuiltin || !isNativeBuiltin ? 1.55 : 1.4;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(outerTopX, topSp.y);
            ctx.quadraticCurveTo(midSp.x + sign * 41, midSp.y, outerBotX, botSp.y - 1);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(innerTopX, topSp.y + 10);
            ctx.lineTo(innerBotX, botSp.y - 1);
            ctx.stroke();
            ctx.restore();
          }
        }
      }

      // 6b) Bent articulated curled chest arm (exact engine/catEngine.ts:7870-7933 & 9497-9576!)
      if (
        paw.curlWeight > 0.05 &&
        typeof raw.getLiveShoulder === 'function' &&
        typeof raw.getLiveCurledPawPos === 'function'
      ) {
        const sh = raw.getLiveShoulder(paw, breath);
        const cp = raw.getLiveCurledPawPos(paw, breath);
        const elbow = { x: sh.x + sign * 8, y: cp.y + 8 };
        const bentPts: Array<{ x: number; y: number }> = [];
        for (let i = 0; i <= 14; i++) {
          const t = i / 14;
          const m = 1 - t;
          bentPts.push({
            x: m * m * sh.x + 2 * m * t * elbow.x + t * t * cp.x,
            y: m * m * sh.y + 2 * m * t * elbow.y + t * t * cp.y,
          });
        }

        const pad = 22;
        const minX = Math.floor(Math.min(sh.x, elbow.x, cp.x) - pad);
        const minY = Math.floor(Math.min(sh.y, elbow.y, cp.y) - pad);
        const maxX = Math.ceil(Math.max(sh.x, elbow.x, cp.x) + pad);
        const maxY = Math.ceil(Math.max(sh.y, elbow.y, cp.y) + pad);
        const boxW = Math.max(2, maxX - minX);
        const boxH = Math.max(2, maxY - minY);
        const pixW = Math.ceil(boxW * scratchScale);
        const pixH = Math.ceil(boxH * scratchScale);
        const scratch = getArmScratch(pixW, pixH);
        if (scratch) {
          const sctx = scratch.ctx;
          const midX = (sh.x + elbow.x + cp.x) / 3;
          const midY = (sh.y + elbow.y + cp.y) / 3;
          const bentAng = Math.atan2(cp.y - sh.y, cp.x - sh.x) - Math.PI / 2;
          const drawBentTex = () => {
            sctx.save();
            sctx.translate(midX, midY);
            sctx.rotate(bentAng);
            drawCroppedTextureInSpace(sctx, partId, armImg, 0, 0, 1.5, 1.12);
            sctx.restore();
          };

          sctx.save();
          sctx.setTransform(scratchScale, 0, 0, scratchScale, -minX * scratchScale, -minY * scratchScale);

          // Bent forearm corridor (lineWidth 21 => halfW 10.5)
          sctx.save();
          traceCorridorPath(sctx, bentPts, 10.8);
          sctx.clip();
          drawBentTex();
          sctx.restore();

          // Plump curled paw dome (12.8 x 11.2, rot sign * 0.2)
          sctx.save();
          sctx.beginPath();
          sctx.ellipse(cp.x, cp.y, 13.0, 11.4, sign * 0.2, 0, Math.PI * 2);
          sctx.clip();
          drawBentTex();
          sctx.restore();

          // Soft shoulder melt (0 -> 0.16)
          sctx.globalCompositeOperation = 'destination-in';
          const fadeGrad = sctx.createLinearGradient(sh.x, sh.y, cp.x, cp.y);
          fadeGrad.addColorStop(0.0, 'rgba(0, 0, 0, 0.0)');
          fadeGrad.addColorStop(0.16, 'rgba(0, 0, 0, 1.0)');
          fadeGrad.addColorStop(1.0, 'rgba(0, 0, 0, 1.0)');
          sctx.fillStyle = fadeGrad;
          sctx.fillRect(minX, minY, boxW, boxH);
          sctx.globalCompositeOperation = 'source-over';
          sctx.restore();

          ctx.save();
          ctx.globalAlpha = Math.min(1, paw.curlWeight);
          ctx.drawImage(scratch.canvas, 0, 0, pixW, pixH, minX, minY, boxW, boxH);

          // Exact native curled forearm & paw contour arc (engine/catEngine.ts:7925-7931 & 9562-9575)
          const curlStrokeCol = armEdgeCol || legLineCol;
          const curlGrad = ctx.createLinearGradient(elbow.x, elbow.y - 12, cp.x, cp.y + 12);
          curlGrad.addColorStop(0.0, colorWithAlpha(curlStrokeCol, 0.0));
          curlGrad.addColorStop(0.28, colorWithAlpha(curlStrokeCol, 0.68));
          curlGrad.addColorStop(0.86, colorWithAlpha(curlStrokeCol, 0.78));
          curlGrad.addColorStop(1.0, colorWithAlpha(curlStrokeCol, 0.35));
          ctx.strokeStyle = curlGrad;
          ctx.lineWidth = isRagdollBuiltin || !isNativeBuiltin ? 1.65 : 1.4;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(elbow.x + sign * 8, elbow.y - 16);
          ctx.quadraticCurveTo(elbow.x + sign * 4, elbow.y + 12, cp.x + sign * 2, cp.y + 10);
          ctx.quadraticCurveTo(cp.x - sign * 11, cp.y + 8, cp.x - sign * 12, cp.y - 4);
          ctx.stroke();
          ctx.restore();
        }
      }

      // 6c) Active reaching/typing/mouse-holding arm (with mouse click drop & impact squash!)
      const activeWeight = Math.max(0, 1 - paw.idleWeight - paw.curlWeight);
      if (activeWeight > 0.05 && paw.mode !== 'peek' && typeof raw.getLiveShoulder === 'function') {
        const sh = raw.getLiveShoulder(paw, breath);
        const mouseClickDrop =
          paw.mode === 'mouse'
            ? Math.max(raw.mouseLeftPress || 0, raw.mouseRightPress || 0, raw.mouseMiddlePress || 0) * 1.8
            : 0;
        const squash = paw.mode === 'privacy' ? 0.24 : paw.impactSquash || 0;
        drawExactPlumpCustomArm(
          partId,
          armImg,
          sh.x,
          sh.y,
          paw.pos.x,
          paw.pos.y + mouseClickDrop,
          squash,
          paw.mode !== 'mouse',
          activeWeight * 1.2,
        );
      }
    };

    drawArmPart('leftArm', raw.leftPaw);
    drawArmPart('rightArm', raw.rightPaw);
  }

  // Layer 4.5: Keep comic FX (dizzy orbiting stars, 💢, chin hearts, Zzz, groom sparkles) ON TOP of custom head/ears!
  if (!skipOverlays && (parts.head?.croppedDataUrl || parts.ears?.croppedDataUrl)) {
    raw.drawCatAliveFx?.(ctx, performance.now(), breath);
  }

  if (!inCatSpace) {
    ctx.restore(); // end peekTransform

    // Layer 4.8: Keep screen-edge gripping paws ON TOP when peeking with custom head/ears
    if (!skipOverlays && peekP > 0.22 && (parts.head?.croppedDataUrl || parts.ears?.croppedDataUrl)) {
      raw.drawScreenEdgePeekPaws?.(ctx, peekP);
    }

    // Layer 5: Keep floating 3D keycap bubbles & mouse click badges ON TOP of custom body/arms/legs!
    if (
      !skipOverlays &&
      (parts.body?.croppedDataUrl ||
        parts.leftArm?.croppedDataUrl ||
        parts.rightArm?.croppedDataUrl ||
        parts.hindLegs?.croppedDataUrl) &&
      raw.showKeyBubbles !== false &&
      !raw.privacyMode &&
      !raw.gamepadActive &&
      peekP < 0.4
    ) {
      raw.drawKeyBubbles?.(ctx);
      raw.drawMouseBadges?.(ctx);
    }
  }

  ctx.restore(); // end viewport / cat-space transform
}

/**
 * Ensures heterochromia (left eye != right eye) ALSO shows the exact individual left & right
 * colors during closed / sleep / happy (^ ^) / petting squint eye states in 2D without touching engine/!
 */
export function drawHeterochromiaEyeOverlay2D(
  ctx: CanvasRenderingContext2D,
  engine: KuroCatEngine,
  skin: CatSkinConfig,
  opts?: { inCatSpace?: boolean },
): void {
  const leftCol = (skin.eyeColorTop || '').trim();
  const rightCol = (skin.rightEyeColorTop || '').trim();
  if (!leftCol || !rightCol || leftCol.toLowerCase() === rightCol.toLowerCase()) return;

  const raw = engine as unknown as Engine2DInternals;
  if (typeof raw.getViewportTransform !== 'function' || typeof raw.spinePoint !== 'function') return;

  const nowEye = performance.now();
  const slowBlinkVal =
    raw.idleAct && raw.idleAct.kind === 'slowBlink'
      ? 0.92 * Math.sin(Math.max(0, Math.min(1, (nowEye - raw.idleAct.t0) / raw.idleAct.dur)) * Math.PI)
      : 0;
  const blinkVal = Math.max(raw.isBlinking ? 1 - Math.abs((raw.blinkProgress || 0) - 1) : 0, slowBlinkVal);
  const yawnClose = Math.min(1, (raw.yawnAmount || 0) * 1.45);
  const stretchClose = Math.min(1, (raw.stretchAmount || 0) * 1.25);
  const groomClose = Math.min(0.85, (raw.groomAmount || 0) * 0.95);
  const forceOpen = (raw.boopCrossEye || 0) > 0.05 || (raw.dizzyAmount || 0) > 0.05;

  const isClosed = (raw.privacyClose || 0) > 0.45 || (raw.sleepAmount || 0) > 0.52;
  const isHappy =
    !isClosed &&
    !forceOpen &&
    (yawnClose > 0.48 ||
      stretchClose > 0.52 ||
      (raw.treatBlissAmt || 0) > 0.36 ||
      ((raw.chinAmount || 0) > 0.36 && blinkVal < 0.3));
  const isSquint =
    !isClosed && !isHappy && !forceOpen && ((raw.squintAmount || 0) > 0.38 || groomClose > 0.48) && blinkVal < 0.3;

  if (!isClosed && !isHappy && !isSquint) return;

  const { offsetX, offsetY, uniformScale } = raw.getViewportTransform();
  const breath = Math.sin(raw.breathPhase || 0) * (1 + (raw.sleepAmount || 0) * 0.65);
  const squint = raw.squintAmount || 0;
  const purrShift = squint > 0.4 ? Math.sin((raw.elapsed || 0) * 22) * 0.45 * squint : 0;
  const peekP = Math.max(0, Math.min(1, raw.peekAmount || 0));
  const headCenter = raw.spinePoint(0.24, breath);
  const hcx = headCenter.x + purrShift;
  const hcy = headCenter.y;
  const headTilt = raw.headTilt || 0;

  const resolvedSkin: ResolvedSkin = raw.customSkin || resolveCustomSkin(skin);
  const contour = resolvedSkin.contour;
  const eScale = contour.eyeScale;
  const wShift = (raw.faceTurnX || 0) * 0.72;
  const eyeY = -1 + contour.eyeOffsetY * 11.0;
  const eyeXs = [wShift - 23.0 * contour.eyeSpacing, wShift + 23.0 * contour.eyeSpacing];
  const eyeCols = [leftCol, rightCol];

  ctx.save();
  if (!opts?.inCatSpace) {
    ctx.translate(offsetX, offsetY);
    ctx.scale(uniformScale, uniformScale);
    if (peekP > 0.004 && raw.peekTransform) {
      const { tx, ty, rot, pivotX, pivotY } = raw.peekTransform;
      ctx.translate(pivotX + tx, pivotY + ty);
      ctx.rotate(rot);
      ctx.translate(-pivotX, -pivotY);
    }
  }
  ctx.translate(hcx, hcy);
  ctx.rotate(headTilt);

  for (let idx = 0; idx < 2; idx++) {
    // For closed & happy, engine already drew left eye in leftCol; only right eye needs repaint.
    // For squint, repaint both so each eye gets its own matching soft glow + crisp slit!
    if (!isSquint && idx === 0) continue;
    const col = eyeCols[idx];
    ctx.save();
    ctx.translate(eyeXs[idx], eyeY);
    ctx.lineCap = 'round';
    if (isClosed) {
      ctx.strokeStyle = col;
      ctx.lineWidth = 3.15;
      ctx.beginPath();
      ctx.moveTo(-13.5 * eScale, -0.5);
      ctx.quadraticCurveTo(0, 5.2 * eScale, 13.5 * eScale, -0.5);
      ctx.stroke();
    } else if (isHappy) {
      ctx.strokeStyle = col;
      ctx.lineWidth = 3.15;
      ctx.beginPath();
      ctx.moveTo(-12.5 * eScale, 2.2);
      ctx.quadraticCurveTo(0, -4.8 * eScale, 12.5 * eScale, 2.2);
      ctx.stroke();
    } else if (isSquint) {
      ctx.strokeStyle = colorWithAlpha(col, 0.48);
      ctx.lineWidth = 4.6;
      ctx.beginPath();
      ctx.moveTo(-12.5 * eScale, 0.2);
      ctx.quadraticCurveTo(0, 2.2 * eScale, 12.5 * eScale, 1.8);
      ctx.stroke();

      ctx.strokeStyle = col;
      ctx.lineWidth = 3.0;
      ctx.beginPath();
      ctx.moveTo(-13.5 * eScale, -0.5);
      ctx.quadraticCurveTo(0, 1.4 * eScale, 13.5 * eScale, 1.2);
      ctx.stroke();
    }
    ctx.restore();
  }

  ctx.restore();
}
