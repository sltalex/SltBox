export type NameTagMaterial = 'silver' | 'gold' | 'rose' | 'cobalt' | 'obsidian' | 'cream' | 'crimson';
export type NameTagStrap = 'red' | 'blue' | 'caramel' | 'pink' | 'green' | 'black' | 'steelchain' | 'chain';
export type NameTagSize = 'compact' | 'standard' | 'large';
export type NameTagFontStyle = 'rounded' | 'pixel' | 'serif' | 'hand';

export interface CatNameTagConfig {
  enabled: boolean;
  collarEnabled?: boolean;
  name: string;
  material: NameTagMaterial;
  strap: NameTagStrap;
  withBell: boolean;
  size: NameTagSize;
  fontStyle: NameTagFontStyle;
  showPawIcon: boolean;
}

export interface CatNameTagEntry {
  hidden?: boolean;
  name: string;
  material: NameTagMaterial;
}

export type CatNameTagMap = Record<string, CatNameTagEntry>;

export const DEFAULT_CAT_TAG_NAMES: Record<string, string> = {
  black: 'Kuro',
  ragdoll: '朵朵',
  'orange-tabby': '大橘',
  calico: '花卷',
  tuxedo: '奥利奥',
  siamese: '煤球',
};

export const DEFAULT_CAT_TAG_NAMES_EN: Record<string, string> = {
  black: 'Kuro',
  ragdoll: 'Latte',
  'orange-tabby': 'Mango',
  calico: 'Mochi',
  tuxedo: 'Oreo',
  siamese: 'Mocha',
};

export function isChineseTagLocale(locale?: string | null): boolean {
  let raw = (locale || '').trim();
  if (!raw || raw.toLowerCase() === 'auto') {
    if (typeof document !== 'undefined' && document.documentElement?.lang) {
      raw = document.documentElement.lang;
    } else if (typeof navigator !== 'undefined') {
      raw = navigator.languages?.[0] || navigator.language || '';
    }
  }
  const primary = raw.replace(/_/g, '-').toLowerCase().split('-')[0];
  return primary === 'zh';
}

export const DEFAULT_CAT_NAME_TAG: CatNameTagConfig = {
  enabled: false,
  name: 'Kuro',
  material: 'silver',
  strap: 'red',
  withBell: true,
  size: 'standard',
  fontStyle: 'rounded',
  showPawIcon: false,
};

export interface NameTagMaterialPalette {
  id: NameTagMaterial;
  label: string;
  baseTop: string;
  baseMid: string;
  baseBottom: string;
  rimColor: string;
  rimHighlight: string;
  borderColor: string;
  textColor: string;
  textOutlineColor: string;
  pawColor: string;
  ringColor: string;
  isDarkFace: boolean;
  specStrength: number;
  rimStrength: number;
  specPower: number;
  grainKind: 'brushed' | 'enamel';
}

export const NAME_TAG_MATERIALS: Record<NameTagMaterial, NameTagMaterialPalette> = {
  gold: {
    id: 'gold',
    label: '香槟雾金',
    baseTop: '#fae8b2',
    baseMid: '#e4c574',
    baseBottom: '#c6a24b',
    rimColor: '#b38e36',
    rimHighlight: '#fff6d6',
    borderColor: 'rgba(104, 72, 18, 0.40)',
    textColor: '#120a02',
    textOutlineColor: 'rgba(255, 248, 224, 0.68)',
    pawColor: 'rgba(54, 32, 6, 0.74)',
    ringColor: '#dfb14a',
    isDarkFace: false,
    specStrength: 0.36,
    rimStrength: 0.28,
    specPower: 34,
    grainKind: 'brushed',
  },
  silver: {
    id: 'silver',
    label: '拉丝钛钢银',
    baseTop: '#f8fbff',
    baseMid: '#dce4ef',
    baseBottom: '#bcc6d6',
    rimColor: '#919db0',
    rimHighlight: '#ffffff',
    borderColor: 'rgba(38, 48, 64, 0.42)',
    textColor: '#090d14',
    textOutlineColor: 'rgba(255, 255, 255, 0.84)',
    pawColor: 'rgba(24, 34, 50, 0.72)',
    ringColor: '#cfd8e4',
    isDarkFace: false,
    specStrength: 0.36,
    rimStrength: 0.28,
    specPower: 36,
    grainKind: 'brushed',
  },
  rose: {
    id: 'rose',
    label: '雾面玫瑰金',
    baseTop: '#f4d8d2',
    baseMid: '#ddb2a9',
    baseBottom: '#bd8d83',
    rimColor: '#a8776d',
    rimHighlight: '#fff0ec',
    borderColor: 'rgba(98, 52, 44, 0.38)',
    textColor: '#180907',
    textOutlineColor: 'rgba(255, 242, 238, 0.68)',
    pawColor: 'rgba(66, 30, 24, 0.74)',
    ringColor: '#d9a499',
    isDarkFace: false,
    specStrength: 0.36,
    rimStrength: 0.28,
    specPower: 36,
    grainKind: 'brushed',
  },
  cobalt: {
    id: 'cobalt',
    label: '电镀宝石蓝',
    baseTop: '#3e6ee8',
    baseMid: '#2349ba',
    baseBottom: '#15318a',
    rimColor: '#2950bd',
    rimHighlight: '#9ec0ff',
    borderColor: 'rgba(220, 234, 255, 0.48)',
    textColor: '#ffffff',
    textOutlineColor: 'rgba(8, 20, 64, 0.85)',
    pawColor: 'rgba(232, 242, 255, 0.88)',
    ringColor: '#cfd8e4',
    isDarkFace: true,
    specStrength: 0.40,
    rimStrength: 0.30,
    specPower: 42,
    grainKind: 'brushed',
  },
  obsidian: {
    id: 'obsidian',
    label: '战术黑钛',
    baseTop: '#2c313b',
    baseMid: '#1b1f27',
    baseBottom: '#101319',
    rimColor: '#565f70',
    rimHighlight: '#c6d0e0',
    borderColor: 'rgba(218, 226, 240, 0.56)',
    textColor: '#f5f8ff',
    textOutlineColor: 'rgba(0, 0, 0, 0.90)',
    pawColor: 'rgba(226, 234, 248, 0.84)',
    ringColor: '#8d98ab',
    isDarkFace: true,
    specStrength: 0.34,
    rimStrength: 0.26,
    specPower: 42,
    grainKind: 'brushed',
  },
  cream: {
    id: 'cream',
    label: '奶油滴胶',
    baseTop: '#ffffff',
    baseMid: '#fcf7ec',
    baseBottom: '#f2e8d4',
    rimColor: '#d8af54',
    rimHighlight: '#fff6d8',
    borderColor: 'rgba(196, 152, 62, 0.68)',
    textColor: '#120e0b',
    textOutlineColor: 'rgba(255, 255, 255, 0.88)',
    pawColor: 'rgba(180, 114, 46, 0.85)',
    ringColor: '#dfb44c',
    isDarkFace: false,
    specStrength: 0.36,
    rimStrength: 0.24,
    specPower: 52,
    grainKind: 'enamel',
  },
  crimson: {
    id: 'crimson',
    label: '朱砂烤漆',
    baseTop: '#d63e32',
    baseMid: '#b5251c',
    baseBottom: '#881611',
    rimColor: '#e5bc5c',
    rimHighlight: '#ffeeb8',
    borderColor: 'rgba(252, 222, 146, 0.76)',
    textColor: '#fff8e2',
    textOutlineColor: 'rgba(64, 8, 6, 0.85)',
    pawColor: 'rgba(255, 234, 172, 0.88)',
    ringColor: '#e2b858',
    isDarkFace: true,
    specStrength: 0.38,
    rimStrength: 0.26,
    specPower: 54,
    grainKind: 'enamel',
  },
};

export interface NameTagStrapStyle {
  id: NameTagStrap;
  label: string;
  color: string;
  edgeColor: string;
  isChain?: boolean;
  chainColor?: string;
  chainHighlight?: string;
}

export const NAME_TAG_STRAPS: Record<NameTagStrap, NameTagStrapStyle> = {
  red: { id: 'red', label: '朱砂红', color: '#c9382e', edgeColor: '#8d1f18' },
  blue: { id: 'blue', label: '雾霾蓝', color: '#477cc0', edgeColor: '#2b548a' },
  caramel: { id: 'caramel', label: '焦糖小皮', color: '#b56a35', edgeColor: '#7a421b' },
  pink: { id: 'pink', label: '樱花粉', color: '#e47c99', edgeColor: '#b5506d' },
  green: { id: 'green', label: '松叶绿', color: '#458f5f', edgeColor: '#2a613d' },
  black: { id: 'black', label: '曜石黑', color: '#242730', edgeColor: '#0f1116' },
  steelchain: {
    id: 'steelchain',
    label: '银色钢珠链',
    color: '#cfd8e4',
    edgeColor: '#7c8799',
    isChain: true,
    chainColor: '#cfd8e4',
    chainHighlight: '#ffffff',
  },
  chain: {
    id: 'chain',
    label: '细金珠链',
    color: '#e2b855',
    edgeColor: '#a87f24',
    isChain: true,
    chainColor: '#e4bd5c',
    chainHighlight: '#fff6d4',
  },
};

export const NAME_TAG_SIZE_SCALE: Record<NameTagSize, number> = {
  compact: 0.86,
  standard: 1.0,
  large: 1.18,
};

export function sanitizeTagName(raw: string): string {
  const trimmed = (raw || '').trim().replace(/\s+/g, ' ');
  return Array.from(trimmed).slice(0, 8).join('');
}

export function isNameTagMaterial(raw: string | null | undefined): raw is NameTagMaterial {
  return (
    raw === 'gold' ||
    raw === 'silver' ||
    raw === 'rose' ||
    raw === 'cobalt' ||
    raw === 'obsidian' ||
    raw === 'cream' ||
    raw === 'crimson'
  );
}

export function normalizeNameTagMaterial(raw: string | null | undefined): NameTagMaterial {
  const norm = raw?.trim().toLowerCase();
  return isNameTagMaterial(norm) ? norm : 'silver';
}

export function getDefaultCatTagName(
  catId: string | undefined,
  customCatName?: string,
  builtin = true,
  locale?: string | null,
): string {
  const id = (catId || 'black').trim();
  if (id === 'dafeiyu') return '';
  const table = isChineseTagLocale(locale) ? DEFAULT_CAT_TAG_NAMES : DEFAULT_CAT_TAG_NAMES_EN;
  if (Object.prototype.hasOwnProperty.call(table, id)) {
    return table[id];
  }
  if (!builtin && customCatName) {
    return sanitizeTagName(customCatName);
  }
  return '';
}

export function resolveCatNameTagEntry(
  catId: string | undefined,
  catNameTags: CatNameTagMap | undefined,
  customCatName?: string,
  builtin = true,
  locale?: string | null,
): CatNameTagEntry {
  const id = (catId || 'black').trim();
  if (id === 'dafeiyu') {
    return { name: '', material: 'silver' };
  }
  const saved =
    catNameTags && Object.prototype.hasOwnProperty.call(catNameTags, id)
      ? catNameTags[id]
      : undefined;
  if (saved) {
    return {
      hidden: saved.hidden === true,
      name: sanitizeTagName(saved.name ?? ''),
      material: normalizeNameTagMaterial(saved.material),
    };
  }
  return {
    name: getDefaultCatTagName(id, customCatName, builtin, locale),
    material: 'silver',
  };
}

export function buildNameTagConfigForCat(opts: {
  catId: string | undefined;
  customCatName?: string;
  builtin?: boolean;
  collarColor: string | undefined;
  catNameTags: CatNameTagMap | undefined;
  overrideName?: string | null;
  overrideMaterial?: NameTagMaterial | null;
  locale?: string | null;
}): CatNameTagConfig {
  const id = (opts.catId || 'black').trim();
  const isDafeiyu = id === 'dafeiyu';
  const entry = resolveCatNameTagEntry(
    id,
    opts.catNameTags,
    opts.customCatName,
    opts.builtin !== false,
    opts.locale,
  );
  const resolvedName =
    opts.overrideName !== undefined && opts.overrideName !== null
      ? sanitizeTagName(opts.overrideName)
      : entry.name;
  const resolvedMat = opts.overrideMaterial ?? entry.material;
  const collar =
    opts.collarColor === 'red' ||
    opts.collarColor === 'blue' ||
    opts.collarColor === 'pink' ||
    opts.collarColor === 'green'
      ? opts.collarColor
      : 'none';
  const collarEnabled = !isDafeiyu && collar !== 'none';
  const enabled = collarEnabled && !entry.hidden && resolvedName.length > 0;
  return {
    enabled,
    collarEnabled,
    name: resolvedName,
    material: resolvedMat,
    strap: collar !== 'none' ? collar : 'red',
    withBell: true,
    size: 'standard',
    fontStyle: 'rounded',
    showPawIcon: false,
  };
}

export function getTagFontFamily(style: NameTagFontStyle): string {
  switch (style) {
    case 'pixel':
      return '"Consolas", "JetBrains Mono", "Courier New", "Microsoft YaHei UI", monospace';
    case 'serif':
      return '"Noto Serif SC", "Songti SC", "SimSun", Georgia, serif';
    case 'hand':
      return '"YouYuan", "PingFang SC", "KaiTi", "Microsoft YaHei UI", sans-serif';
    case 'rounded':
    default:
      return '"PingFang SC", "Microsoft YaHei UI", "Hiragino Sans GB", "Segoe UI", system-ui, sans-serif';
  }
}

export function drawMiniPawVector(
  g: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  color: string,
): void {
  g.save();
  g.fillStyle = color;
  g.beginPath();
  g.ellipse(cx, cy + r * 0.28, r * 0.62, r * 0.46, 0, 0, Math.PI * 2);
  g.fill();
  const toes: Array<[number, number, number, number, number]> = [
    [-0.64, -0.22, 0.24, 0.30, -0.35],
    [-0.22, -0.52, 0.24, 0.32, -0.10],
    [0.22, -0.52, 0.24, 0.32, 0.10],
    [0.64, -0.22, 0.24, 0.30, 0.35],
  ];
  for (const [tx, ty, rx, ry, rot] of toes) {
    g.beginPath();
    g.ellipse(cx + tx * r, cy + ty * r, rx * r, ry * r, rot, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
}

function paintMaterialSurface(
  g: CanvasRenderingContext2D,
  w: number,
  h: number,
  pal: NameTagMaterialPalette,
): void {
  const grad = g.createLinearGradient(0, 0, w * 0.32, h);
  grad.addColorStop(0.0, pal.baseTop);
  grad.addColorStop(0.50, pal.baseMid);
  grad.addColorStop(1.0, pal.baseBottom);
  g.fillStyle = grad;
  g.fillRect(0, 0, w, h);

  if (pal.grainKind === 'brushed') {
    g.save();
    for (let y = 4; y < h; y += 5) {
      g.fillStyle = y % 10 === 0 ? 'rgba(255,255,255,0.045)' : 'rgba(20,24,32,0.025)';
      g.fillRect(0, y, w, 1.5);
    }
    const sheen = g.createLinearGradient(0, 0, w, h);
    sheen.addColorStop(0.0, 'rgba(255,255,255,0.14)');
    sheen.addColorStop(0.5, 'rgba(255,255,255,0.0)');
    sheen.addColorStop(1.0, 'rgba(0,0,0,0.06)');
    g.fillStyle = sheen;
    g.fillRect(0, 0, w, h);
    g.restore();
  } else {
    const dome = g.createLinearGradient(0, 0, 0, h);
    dome.addColorStop(0.0, 'rgba(255, 255, 255, 0.22)');
    dome.addColorStop(0.28, 'rgba(255, 255, 255, 0.02)');
    dome.addColorStop(0.82, 'rgba(0, 0, 0, 0.02)');
    dome.addColorStop(1.0, 'rgba(0, 0, 0, 0.12)');
    g.fillStyle = dome;
    g.fillRect(0, 0, w, h);
  }
}

export function drawEngravedTextFitted(
  g: CanvasRenderingContext2D,
  text: string,
  cx: number,
  cy: number,
  maxWidth: number,
  maxFontPx: number,
  minFontPx: number,
  fontStyle: NameTagFontStyle,
  pal: NameTagMaterialPalette,
  weight = 700,
): number {
  const family = getTagFontFamily(fontStyle);
  const display = text || 'Kuro';
  const isSmallCanvas = maxFontPx < 32;
  const effectiveWeight = isSmallCanvas ? Math.min(weight, 700) : Math.min(weight, 800);
  const fitStep = isSmallCanvas ? 0.5 : 2;

  let fontPx = maxFontPx;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  while (fontPx > minFontPx) {
    g.font = `${effectiveWeight} ${fontPx}px ${family}`;
    if (g.measureText(display).width <= maxWidth) break;
    fontPx = Math.max(minFontPx, fontPx - fitStep);
  }
  g.font = `${effectiveWeight} ${fontPx}px ${family}`;
  g.lineJoin = 'round';
  g.lineCap = 'round';

  if (isSmallCanvas) {
    // 2D logical canvas (~9–15px): NEVER add black thickening stroke (which blobs CJK glyphs).
    // Draw only a razor-thin proportional contrast halo behind crisp 700-weight fillText.
    g.strokeStyle = pal.textOutlineColor;
    g.lineWidth = Math.max(0.55, Math.min(1.15, fontPx * 0.085));
    g.strokeText(display, cx, cy + fontPx * 0.03, maxWidth);

    g.fillStyle = pal.textColor;
    g.fillText(display, cx, cy, maxWidth);
    return fontPx;
  }

  // High-resolution 3D texture canvas (512×288, ~58–138px): strictly proportional halo + whisper bolding
  g.strokeStyle = pal.textOutlineColor;
  g.lineWidth = fontPx * 0.068;
  g.strokeText(display, cx, cy + fontPx * 0.018, maxWidth);

  const extraBoldRatio = fontStyle === 'serif' || fontStyle === 'hand' ? 0.032 : 0.012;
  if (extraBoldRatio > 0) {
    g.strokeStyle = pal.textColor;
    g.lineWidth = fontPx * extraBoldRatio;
    g.strokeText(display, cx, cy, maxWidth);
  }

  g.fillStyle = pal.textColor;
  g.fillText(display, cx, cy, maxWidth);
  return fontPx;
}

/**
 * Generates a razor-sharp 512×288 Canvas texture for KuroCat's signature 小鱼干猫牌 (Little Fish Cat Tag).
 */
export function buildFishTagFaceCanvas(cfg: CatNameTagConfig): HTMLCanvasElement {
  const pal = NAME_TAG_MATERIALS[cfg.material];
  const name = sanitizeTagName(cfg.name) || 'Kuro';
  const W = 512;
  const H = 288;

  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;

  paintMaterialSurface(g, W, H, pal);

  g.save();
  // Clean perimeter outline around fish body
  g.strokeStyle = pal.borderColor;
  g.lineWidth = 6;
  g.beginPath();
  g.ellipse(W * 0.405, H * 0.51, W * 0.345, H * 0.415, 0, 0, Math.PI * 2);
  g.stroke();

  // Cute fish eye dot near head (left)
  g.fillStyle = pal.textColor;
  g.beginPath();
  g.arc(W * 0.115, H * 0.47, 9.5, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = pal.textOutlineColor;
  g.beginPath();
  g.arc(W * 0.111, H * 0.455, 3, 0, Math.PI * 2);
  g.fill();

  // Delicate tail fin lines on right tail
  g.strokeStyle = pal.borderColor;
  g.lineWidth = 5;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(W * 0.79, H * 0.50);
  g.lineTo(W * 0.92, H * 0.34);
  g.moveTo(W * 0.80, H * 0.50);
  g.lineTo(W * 0.93, H * 0.50);
  g.moveTo(W * 0.79, H * 0.50);
  g.lineTo(W * 0.92, H * 0.66);
  g.stroke();

  if (cfg.showPawIcon) {
    drawMiniPawVector(g, W * 0.44, H * 0.225, 17, pal.pawColor);
  }
  drawEngravedTextFitted(
    g,
    name,
    W * 0.44,
    cfg.showPawIcon ? H * 0.58 : H * 0.525,
    W * 0.59,
    142,
    58,
    cfg.fontStyle,
    pal,
    900,
  );
  g.restore();

  return c;
}

export function buildFishTagBackCanvas(material: NameTagMaterial): HTMLCanvasElement {
  const pal = NAME_TAG_MATERIALS[material];
  const W = 256;
  const H = 144;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  paintMaterialSurface(g, W, H, pal);
  drawMiniPawVector(g, W * 0.42, H * 0.50, 20, pal.pawColor);
  return c;
}
