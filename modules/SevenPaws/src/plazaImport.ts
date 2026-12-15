import rules from '../appearance-schema.json' with { type: 'json' };
import seeds from './plazaSeedSkins.json' with { type: 'json' };
import { createAppearanceDraft, updateAppearanceDraft } from './appearanceDraft';
import { asRecord, asset, isPartImage, localPlazaLimit, normalizePlazaExtras, partImageLimit, partNames, plazaOrigin } from './plazaAppearance';
import type { CatSpot, CustomCat } from './types';

export const maxPlazaPackageBytes = 8 * 1024 * 1024;
const plaza = plazaOrigin + '/skins/api/skins/code/';
const color = /^#[\da-f]{6}$/i;
const metadata = new Set(['id', 'name', 'emoji', 'builtin', 'spots']);
const editable = Object.entries(rules).filter(([key]) =>
  !['version', 'preset', 'character', 'collar', 'headphones'].includes(key));

async function parseStream(stream: ReadableStream<Uint8Array>, limit = maxPlazaPackageBytes): Promise<unknown> {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      bytes += value.byteLength;
      if (bytes > limit) throw new Error('皮肤内容过大。');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function loadPackage(text: string): Promise<unknown> {
  if (text.startsWith('{')) return JSON.parse(text);
  if (/^KCAT[01]-/.test(text)) {
    const encoded = text.slice(6);
    if (!/^[\w-]+$/.test(encoded)) throw new Error('导出码格式不正确。');
    const data = Uint8Array.from(atob(encoded.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
    const stream = new Blob([data]).stream();
    return parseStream(text.startsWith('KCAT1-') ? stream.pipeThrough(new DecompressionStream('deflate-raw')) : stream);
  }

  const code = text.toUpperCase();
  const match = /^(KC(?:2D|3D)?)-([A-Z0-9]{1,16})$/.exec(code);
  if (!match) throw new Error('请输入皮肤广场领养码、离线导出码或皮肤 JSON。');

  let unavailable = false;
  try {
    const response = await fetch(plaza + code, {
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000),
    });
    if (response.ok && response.body) {
      const result = asRecord(await parseStream(response.body));
      if (result?.ok === true) {
        const payload = result.item ?? result.package ?? result.data;
        if (payload) return payload;
      }
      if (result?.skin || result?.sprite2d || result?.procedural3d || result?.glb3d) return result;
    }
    unavailable = response.status !== 404;
  } catch {
    unavailable = true;
  }

  const mode = match[1] === 'KC2D' ? '2d' : match[1] === 'KC3D' ? '3d' : undefined;
  const seed = seeds.find(item => item.shortCode === 'KC-' + match[2] && (!mode || item.dimensions.includes(mode)));
  if (seed) return seed;
  throw new Error(unavailable ? '无法连接皮肤广场，请改用离线导出码或 JSON。' : '未找到这个领养码。');
}


async function readPart(url: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(url, { credentials:'omit', redirect:'error', signal });
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!response.ok || !response.body ||
      (mime && !['image/png','image/webp','image/jpeg','application/octet-stream'].includes(mime)))
    throw new Error('广场服装资源暂时无法读取。');
  const reader = response.body.getReader();
  const bins: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  try {
    while (true) {
      const {value,done} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > partImageLimit) throw new Error('广场部件图片过大。');
      bins.push(new Uint8Array(value));
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const data = new Uint8Array(await new Blob(bins).arrayBuffer());
  const has = (prefix: number[], offset = 0) => prefix.every((value,index) => data[offset+index] === value);
  const format = has([137,80,78,71,13,10,26,10]) ? 'png' :
    has([255,216,255]) ? 'jpeg' :
    has([82,73,70,70]) && has([87,69,66,80],8) ? 'webp' : undefined;
  if (!format) throw new Error('广场部件不是受支持的图片。');
  let binary = '';
  for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i,i+8192));
  return 'data:image/' + format + ';base64,' + btoa(binary);
}

async function loadParts(pack: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  const downloads = new Map<string, Promise<string>>();
  const signal = AbortSignal.timeout(15000);
  const pending: Promise<void>[] = [];
  for (const key of ['customParts2D','customParts3D'] as const) {
    const raw = asRecord(pack[key]);
    if (!raw) continue;
    const parts: Record<string, unknown> = {};
    for (const part of partNames) {
      const value = asRecord(raw[part]);
      if (!value) continue;
      const {sourceDataUrl: _source, croppedDataUrl:crop, ...placement} = value;
      if (isPartImage(crop)) {
        parts[part] = { ...placement, croppedDataUrl:crop };
        continue;
      }
      const croppedRef = asRecord(value.croppedAsset) ?? {
        url: value.croppedUrl ?? value.croppedImageUrl ?? crop,
        assetId: value.croppedAssetId,
      };
      const ref = asset(croppedRef) ?? asset(value);
      if (ref?.dataUrl && isPartImage(ref.dataUrl)) {
        parts[part] = { ...placement, croppedDataUrl:ref.dataUrl };
      } else if (ref?.url) {
        const url = ref.url;
        const download = downloads.get(url) ?? readPart(url,signal);
        downloads.set(url,download);
        pending.push(download.then(data => { parts[part] = { ...placement, croppedDataUrl:data }; }));
      } else if (Object.keys(value).length) {
        throw new Error('角色包缺少部件裁剪图（' + part + '），请使用广场领养码重新导入。');
      }
    }
    result[key] = parts;
  }
  await Promise.all(pending);
  return result;
}

async function loadCustomAccessories(value: unknown) {
  const loadout = asRecord(value);
  if (!loadout) return value;
  const slots = asRecord(loadout.customSlotAccessories);
  const signal = AbortSignal.timeout(15000);
  const downloads = new Map<string, Promise<string | undefined>>();
  async function load(item: unknown) {
    const record = asRecord(item);
    if (!record || isPartImage(record.dataUrl)) return item;
    const ref = asset({ ...record, url: record.url ?? record.dataUrl });
    if (!ref?.url) return item;
    const download = downloads.get(ref.url) ?? readPart(ref.url, signal).catch(() => undefined);
    downloads.set(ref.url, download);
    const dataUrl = await download;
    return dataUrl ? { ...record, dataUrl } : item;
  }
  const customSlotAccessories = { ...slots };
  const [, customSticker] = await Promise.all([
    Promise.all((['headTop','face','neck','headset'] as const).map(async slot => {
      if (slots?.[slot]) customSlotAccessories[slot] = await load(slots[slot]);
    })),
    load(loadout.customSticker),
  ]);
  return { ...loadout, customSlotAccessories, customSticker };
}

function spotPaint(tint: unknown): { color: string; opacity?: number } | undefined {
  if (typeof tint !== 'string') return;
  const text = tint.trim();
  if (color.test(text)) return { color: text };
  const hex = /^#([\da-f]{3}|[\da-f]{8})$/i.exec(text)?.[1];
  if (hex?.length === 3) return { color: '#' + [...hex].map(ch => ch + ch).join('') };
  if (hex) return { color: '#' + hex.slice(0, 6), opacity: parseInt(hex.slice(6), 16) / 255 };
  const rgb = /^(rgb|rgba)\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(\d*\.?\d+))?\s*\)$/i.exec(text);
  if (!rgb || (rgb[1].toLowerCase() === 'rgba') !== (rgb[5] !== undefined)) return;
  return {
    color: '#' + rgb.slice(2, 5).map(channel => Math.min(255, Number(channel)).toString(16).padStart(2, '0')).join(''),
    opacity: rgb[5] === undefined ? undefined : Math.min(1, Number(rgb[5])),
  };
}

function convertSpot(value: unknown): CatSpot | undefined {
  const spot = asRecord(value);
  if (!spot || (spot.part !== 'head' && spot.part !== 'body')) return;
  const { part, x, y, rx, ry, rotation = 0 } = spot;
  const paint = spotPaint(spot.color);
  if (!paint) return;
  const opacity = spot.opacity ?? paint.opacity ?? 1;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof rx !== 'number' ||
      typeof ry !== 'number' || typeof rotation !== 'number' || typeof opacity !== 'number' ||
      ![x, y, rx, ry, rotation, opacity].every(Number.isFinite)) return;
  const width = rx / (part === 'head' ? 104 : 130);
  const height = ry / (part === 'head' ? 72 : 150);
  if (Math.abs(x) > 1 || Math.abs(y) > 1 || width < .005 || width > .6 ||
      height < .005 || height > .6 || opacity < 0 || opacity > 1) return;
  return { part, x: (x + 1) / 2, y: (y + 1) / 2, rx: width, ry: height,
    rotation: ((rotation % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI)) * 180 / Math.PI,
    color: paint.color, opacity };
}

export async function importPlazaAppearance(input: string): Promise<{ cat: CustomCat; omissions: string[] }> {
  const text = input.trim();
  if (!text || new TextEncoder().encode(text).length > maxPlazaPackageBytes) throw new Error('皮肤内容为空或过大。');

  const raw = asRecord(await loadPackage(text));
  const item = asRecord(raw?.item) ?? asRecord(raw?.data) ?? raw;
  const pack = asRecord(item?.package) ?? item;
  if (!pack || (pack.schemaVersion !== undefined && pack.schemaVersion !== 1) ||
      (pack.kind !== undefined && !['kurocat_skin_package','parametric_cat','sprite_2d','procedural_3d','glb_3d'].includes(String(pack.kind)))) {
    throw new Error('无法识别这个版本的 KuroCat 皮肤包。');
  }
  const skin = asRecord(pack.skin) ?? {};
  const [parts, loadedAccessories] = await Promise.all([loadParts(pack), loadCustomAccessories(pack.accessories)]);
  const rawExtras = { ...pack, ...parts, accessories:loadedAccessories, fur:skin };
  if (new TextEncoder().encode(JSON.stringify(parts)).length > localPlazaLimit)
    throw new Error('这套服装贴图超过本机容量。');
  const extras = normalizePlazaExtras(rawExtras);
  if (!extras && Object.values(parts).some(value => Object.keys(value as object).length))
    throw new Error('无法保存这套服装贴图，外观数据过大。');
  const kind = pack.characterKind ?? (pack.sprite2d ? 'sprite_2d' : pack.procedural3d ? 'procedural_3d' :
    pack.glb3d ? 'glb_3d' : pack.kind === 'kurocat_skin_package' ? 'parametric_cat' : pack.kind ?? 'parametric_cat');
  if (kind !== 'parametric_cat' &&
      !(kind === 'sprite_2d' && extras?.sprite2d || kind === 'procedural_3d' && extras?.procedural3d ||
        kind === 'glb_3d' && extras?.glb3d)) {
    throw new Error('角色包缺少可读取的图层或模型资源，请重新从广场导出。');
  }
  if (kind === 'parametric_cat' && (typeof skin.furColor !== 'string' || !color.test(skin.furColor))) {
    throw new Error('皮肤包缺少有效的主毛色。');
  }
  const title = [pack.title, skin.name].find(value => typeof value === 'string' && value.trim());
  const cat = createAppearanceDraft({
    id: 'black', name: '导入猫咪', furColor: typeof skin.furColor === 'string' && color.test(skin.furColor) ? skin.furColor : '#141314',
    eyeColorTop: typeof skin.eyeColorTop === 'string' && color.test(skin.eyeColorTop) ? skin.eyeColorTop : '#d4f044',
  });
  cat.name = (typeof title === 'string' ? title.trim() : '导入猫咪').slice(0, 16);
  cat.kuro!.collar = 'none';
  if (extras) cat.plaza = extras;
  const omissions = new Set<string>();
  const allowed = new Set(editable.map(([key]) => key));
  for (const [key, value] of Object.entries(skin)) {
    if (!allowed.has(key) && !metadata.has(key) && !Object.hasOwn(extras?.fur ?? {}, key) && value !== undefined && value !== null) omissions.add('部分原版外观参数');
  }
  for (const [key, rule] of editable) {
    const value = skin[key];
    if (value === undefined || value === null) continue;
    if (rule.kind === 'color' && typeof value === 'string' && color.test(value) ||
        'values' in rule && typeof value === 'string' && rule.values.includes(value) ||
        'min' in rule && 'max' in rule && typeof value === 'number' && Number.isFinite(value) &&
          value >= rule.min && value <= rule.max) {
      updateAppearanceDraft(cat, key, value as string | number);
    } else {
      omissions.add('部分原版外观参数');
    }
  }
  if (skin.rightEyeColorTop === undefined) cat.eye2 = cat.eye;
  const pattern = cat.kuro!.pattern;
  if (pattern === 'solid' || pattern === 'tabby' || pattern === 'calico' || pattern === 'bicolor') cat.pattern = pattern;
  if (Array.isArray(skin.spots)) {
    for (const rawSpot of skin.spots) {
      const spot = convertSpot(rawSpot);
      if (spot && cat.spots.length < 16) cat.spots.push(spot);
      else omissions.add('部分斑点');
    }
  }
  const accessories = asRecord(pack.accessories);
  if (accessories && ['headTop','face','neck','headset'].some(key =>
      accessories[key] && extras?.accessories?.[key as 'headTop' | 'face' | 'neck' | 'headset'] !== accessories[key]) ||
      (accessories?.customSticker && !extras?.accessories?.customSticker) ||
      Object.entries(asRecord(accessories?.customSlotAccessories) ?? {}).some(([key, value]) =>
        value && !Object.hasOwn(extras?.accessories?.customSlotAccessories ?? {}, key))) {
    omissions.add('原版自制饰品或贴图');
  }
  return { cat, omissions: [...omissions] };
}
