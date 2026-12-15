import type { AccessoryLoadout, CustomCatParts2D, Glb3DSpec, Procedural3DSpec, Sprite2DSpec } from '../vendor/kurocat/src/wardrobeTypes';
import { normalizeCommunityAccessory } from './plazaAccessorySpec';

export interface PlazaExtras {
  characterType?: 'cat' | 'animal' | 'anime' | 'mascot' | 'meme';
  sprite2d?: Sprite2DSpec;
  procedural3d?: Procedural3DSpec;
  glb3d?: Glb3DSpec;
  accessories?: AccessoryLoadout;
  customParts2D?: CustomCatParts2D;
  customParts3D?: CustomCatParts2D;
  fur?: Record<string, string | boolean>;
}

export function isFelinePlaza(extras?: PlazaExtras): boolean {
  if (extras?.characterType) return extras.characterType === 'cat';
  return !(extras?.sprite2d || extras?.procedural3d || extras?.glb3d);
}

export const plazaAppearanceLimit = 24 * 1024;
export const plazaOrigin = 'http://cat.2leaves.cn';
const legacyPlazaOrigin = 'https://kurocat.org';
const hex = /^#[\da-f]{6}$/i;
export const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

const num = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;

export function asset(value: unknown, model = false) {
  const raw = asRecord(value);
  if (!raw) return;
  const assetId = typeof raw.assetId === 'string' && /^[\w-]{1,128}$/.test(raw.assetId) ? raw.assetId : '';
  const external = typeof raw.url === 'string' ? raw.url : '';
  const inline = typeof raw.dataUrl === 'string' ? raw.dataUrl : external.startsWith('data:') ? external : '';
  if (inline && inline.length <= plazaAppearanceLimit &&
      (model ? /^data:model\/gltf-binary;base64,[a-z\d+/=]+$/i : /^data:image\/(?:png|webp|jpeg);base64,[a-z\d+/=]+$/i).test(inline)) {
    return { assetId, dataUrl: inline };
  }
  const url = external && !external.startsWith('data:') ? external : assetId ? '/api/v1/assets/' + assetId : '';
  if (!url || url.length > 512) return;
  try {
    const parsed = new URL(url, plazaOrigin);
    if ((parsed.origin === plazaOrigin || parsed.origin === legacyPlazaOrigin) &&
        !parsed.username && !parsed.password &&
        /^\/(?:skins\/)?(?:api\/|assets\/|uploads\/|media\/)/.test(parsed.pathname)) {
      return { assetId, url: plazaOrigin + parsed.pathname + parsed.search + parsed.hash };
    }
  } catch { /* Invalid asset reference. */ }
}

const slots = {
  headTop: ['witch-hat', 'beret', 'sprout', 'halo', 'straw-hat', 'fish-clip', 'chef-hat', 'bucket-hat'],
  face: ['pixel-shades', 'round-glasses', 'heart-blush'],
  neck: ['red-bowtie'],
} as const;


export const partNames = ['ears','head','leftArm','rightArm','body','hindLegs','tail'] as const;
export const localPlazaLimit = 4 * 1024 * 1024;
export const partImageLimit = 768 * 1024;
const rasterData = /^data:image\/(?:png|webp|jpeg);base64,[a-z\d+/=]+$/i;

export function isPartImage(value: unknown): value is string {
  return typeof value === 'string' && value.length <= Math.ceil(partImageLimit / 3) * 4 + 32 &&
    rasterData.test(value);
}

function normalizeParts(value: unknown): CustomCatParts2D | undefined {
  const raw = asRecord(value);
  if (!raw) return;
  const parts: CustomCatParts2D = {};
  for (const part of partNames) {
    const data = asRecord(raw[part]);
    if (!data || !isPartImage(data.croppedDataUrl)) continue;
    parts[part] = {
      part, sourceDataUrl: '', croppedDataUrl: data.croppedDataUrl,
      offsetX: num(data.offsetX,-4096,4096,0), offsetY: num(data.offsetY,-4096,4096,0),
      scale: num(data.scale,.01,20,1), rotationDeg: num(data.rotationDeg,-360,360,0),
      flipX: data.flipX === true,
      ...(typeof data.keepDynamicFace === 'boolean' ? { keepDynamicFace: data.keepDynamicFace } : {}),
    };
  }
  return Object.keys(parts).length ? parts : undefined;
}

export function normalizePlazaExtras(value: unknown): PlazaExtras | undefined {
  const raw = asRecord(value);
  if (!raw) return;
  const out: PlazaExtras = {};
  const characterType = typeof raw.characterType === 'string' ? raw.characterType.trim().toLowerCase() : '';
  if (characterType === 'cat' || characterType === 'animal' || characterType === 'anime' ||
      characterType === 'mascot' || characterType === 'meme') out.characterType = characterType;
  for (const key of ['customParts2D','customParts3D'] as const) {
    const parts = normalizeParts(raw[key]);
    if (parts) out[key] = parts;
  }
  const layerSpec = asRecord(raw.sprite2d);
  const layers = asRecord(layerSpec?.layers);
  if (layerSpec && layers) {
    const verified: Sprite2DSpec['layers'] = {};
    for (const name of ['base','leftPaw','rightPaw','leftPawDown','rightPawDown','leftPawMouse','blink','happy','sleep','privacy','tail','eyes','overlay'] as const) {
      const layer = asRecord(layers[name]);
      const ref = asset(layer);
      if (layer && ref) verified[name] = { ...ref, x: num(layer.x,-2,2,0), y: num(layer.y,-2,2,0),
        scale: num(layer.scale,.05,5,1), pivotX: num(layer.pivotX,-2,2,.5), pivotY: num(layer.pivotY,-2,2,.5),
        ...(typeof layer.restDeg === 'number' ? {restDeg:num(layer.restDeg,-360,360,0)} : {}),
        ...(typeof layer.tapDeg === 'number' ? {tapDeg:num(layer.tapDeg,-360,360,0)} : {}) };
    }
    if (verified.base) {
      const sprite: Sprite2DSpec = {
        layers: verified, breathAmp: num(layerSpec.breathAmp,0,.2,.025),
        canvasWidth: num(layerSpec.canvasWidth,16,4096,512), canvasHeight: num(layerSpec.canvasHeight,16,4096,512),
      };
      if (typeof layerSpec.showKuroKeyboard === 'boolean') sprite.showKuroKeyboard = layerSpec.showKuroKeyboard;
      const mouse = asRecord(layerSpec.mouse);
      if (mouse) {
        const settings: NonNullable<Sprite2DSpec['mouse']> = {};
        for (const [key, min, max] of [
        ['reachX', -.6, .6], ['reachY', -.4, .4], ['bodyShiftRatio', 0, .72], ['tiltDeg', -45, 45],
        ] as const) {
          const value = mouse[key];
          if (typeof value === 'number' && Number.isFinite(value)) settings[key] = num(value, min, max, 0);
        }
        if (Object.keys(settings).length) sprite.mouse = settings;
      }
      const chibi = asRecord(layerSpec.animeChibi);
      if (chibi?.enabled === true) {
        sprite.animeChibi = { enabled: true };
        const palette = asRecord(chibi.sleevePalette);
        if (palette) {
          const colors: NonNullable<NonNullable<Sprite2DSpec['animeChibi']>['sleevePalette']> = {};
          for (const key of ['top','mid','bright','cuff','rib','outline','skin'] as const) {
            const value = palette[key];
            if (typeof value === 'string' && hex.test(value)) colors[key] = value;
          }
          if (Object.keys(colors).length) sprite.animeChibi.sleevePalette = colors;
        }
      }
      const theme = asRecord(layerSpec.peripheralTheme);
      if (theme) {
        const peripherals: NonNullable<Sprite2DSpec['peripheralTheme']> = {};
        if (theme.keyboard === 'default' || theme.keyboard === 'foundation_rgb') peripherals.keyboard = theme.keyboard;
        if (theme.mouse === 'default' || theme.mouse === 'milktea_rgb') peripherals.mouse = theme.mouse;
        const badge = asset({ dataUrl: theme.mouseBadgeDataUrl })?.dataUrl;
        if (badge) peripherals.mouseBadgeDataUrl = badge;
        if (Object.keys(peripherals).length) sprite.peripheralTheme = peripherals;
      }
      out.sprite2d = sprite;
    }
  }

  const geometry = asRecord(raw.procedural3d);
  if (geometry && Array.isArray(geometry.primitives) && geometry.primitives.length <= 96) {
    type Primitive = Procedural3DSpec['primitives'][number];
    const vec = (x: unknown, lo: number, hi: number): Primitive['pos'] | undefined =>
      Array.isArray(x) && x.length === 3 && x.every(v => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi)
        ? [x[0],x[1],x[2]] : undefined;
    const primitives: Primitive[] = [];
    for (const value of geometry.primitives) {
      const item = asRecord(value);
      if (!item || !['sphere','ellipsoid','box','roundedBox','cylinder','cone','torus','capsule'].includes(String(item.shape)) ||
          !['body','head','leftArm','rightArm','tail','prop'].includes(String(item.mount))) continue;
      const pos = vec(item.pos,-8,8), scale = vec(item.scale,.001,8), rot = vec(item.rot,-20,20);
      const from = vec(item.from,-8,8), to = vec(item.to,-8,8);
      const endpoints = from && to && from.some((value, index) => value !== to[index]);
      if ((!endpoints && (!pos || !scale)) || typeof item.color !== 'string' || !hex.test(item.color)) continue;
      primitives.push({ mount:item.mount as Primitive['mount'], shape:item.shape as Primitive['shape'],
        ...(endpoints ? { from, to, radius:num(item.radius,.015,.6,.085) } : { pos, scale, rot }),
        color:item.color, roughness:num(item.roughness,0,1,.6),
        ...(typeof item.emissive === 'string' && hex.test(item.emissive) ? { emissive:item.emissive } : {}) });
    }
    if (primitives.length) out.procedural3d = {
      primitives,
      ...(typeof geometry.showKuroKeyboard === 'boolean' ? { showKuroKeyboard: geometry.showKuroKeyboard } : {}),
      ...(typeof geometry.accentColor === 'string' && hex.test(geometry.accentColor) ? { accentColor: geometry.accentColor } : {}),
      ...(typeof geometry.outlineColor === 'string' && hex.test(geometry.outlineColor) ? { outlineColor: geometry.outlineColor } : {}),
    };
  }

  const model = asRecord(raw.glb3d);
  const ref = asset(model, true);
  if (model && ref) out.glb3d = { ...ref, scale:num(model.scale,.3,2.2,1),
    offsetY:num(model.offsetY,-.8,.8,0), facingYaw:num(model.facingYaw,-7,7,0),
    ...(typeof model.showKuroKeyboard === 'boolean' ? { showKuroKeyboard: model.showKuroKeyboard } : {}) };

  const clothes = asRecord(raw.accessories);
  if (clothes) {
    const loadout: AccessoryLoadout = { headTop:null, face:null, neck:null };
    for (const [slot, allowed] of Object.entries(slots)) {
      const id = clothes[slot];
      if (typeof id === 'string' && (allowed as readonly string[]).includes(id)) loadout[slot as keyof typeof slots] = id;
    }
    loadout.headset = clothes.headset === true;
    for (const key of ['headTopColor','headTopAccent','neckColor','neckAccent'] as const) {
      const value = clothes[key];
      if (typeof value === 'string' && hex.test(value)) loadout[key] = value;
    }
    const transforms = asRecord(clothes.transforms);
    for (const slot of ['headTop','face','neck','headset'] as const) {
      const transform = asRecord(transforms?.[slot]);
      if (transform) (loadout.transforms ??= {})[slot] = { x:num(transform.x,-2,2,0), y:num(transform.y,-2,2,0), scale:num(transform.scale,.2,3,1) };
    }
    const custom = asRecord(clothes.customSlotAccessories);
    const customMeta = asRecord(clothes.customSlotMeta);
    for (const slot of ['headTop','face','neck','headset'] as const) {
      const item = asRecord(custom?.[slot]);
      const image = item?.dataUrl ?? asset(item)?.dataUrl;
      if (!item || !isPartImage(image)) continue;
      const meta = asRecord(customMeta?.[slot]);
      const ids = [meta?.id, item.id];
      const id = ids.find((value): value is string => typeof value === 'string' && /^[\w:-]{1,128}$/.test(value)) ?? slot;
      const name = typeof item.name === 'string' ? item.name.slice(0,32) : slot;
      (loadout.customSlotAccessories ??= {})[slot] = { slot, id, name, dataUrl:image };
      if (meta) (loadout.customSlotMeta ??= {})[slot] = {
        slot, id, name,
        ...(typeof meta.imageHash === 'string' && /^[a-f\d]{8,64}$/i.test(meta.imageHash) ? { imageHash:meta.imageHash } : {}),
        ...(typeof meta.sourceSkinId === 'string' && /^[\w:-]{1,128}$/.test(meta.sourceSkinId) ? { sourceSkinId:meta.sourceSkinId } : {}),
      };
    }
    const community = asRecord(clothes.communitySlotAccessories);
    for (const slot of ['headTop', 'face', 'neck'] as const) {
      const item = normalizeCommunityAccessory(community?.[slot], slot);
      if (!item) continue;
      (loadout.communitySlotAccessories ??= {})[slot] = item;
      (loadout.communitySlotMeta ??= {})[slot] = {
        id: item.id, name: item.name, shortCode: item.shortCode, mode: item.spec.mode, slot,
      };
    }
    const sticker = asRecord(clothes.customSticker);
    const stickerImage = sticker?.dataUrl ?? asset(sticker)?.dataUrl;
    if (sticker && isPartImage(stickerImage)) loadout.customSticker = {
      name:typeof sticker.name === 'string' ? sticker.name.slice(0,32) : 'Sticker', dataUrl:stickerImage,
      x:num(sticker.x,-2,2,0), y:num(sticker.y,-2,2,0), scale:num(sticker.scale,.05,3,1),
      rotationDeg:num(sticker.rotationDeg,-360,360,0),
    };
    if (loadout.headTop || loadout.face || loadout.neck || loadout.headset ||
        loadout.customSlotAccessories || loadout.customSticker || loadout.communitySlotAccessories) out.accessories = loadout;
  }

  const fur = asRecord(raw.fur);
  if (fur) {
    const fields: NonNullable<PlazaExtras['fur']> = {};
    for (const key of ['armColor','earOuterColor','earTipColor','earTuftColor','furSecondaryColor','tailColor',
      'tailTipColor','foreheadBridgeColor','flankColor','eyeColorBottom','rightEyeColorBottom','blushColor','whiskerColor']) {
      const value = fur[key];
      if (typeof value === 'string' && hex.test(value)) fields[key] = value;
    }
    for (const key of ['tailFluffy','tailStripes','eyeCatchlight','blushAlways']) {
      const value = fur[key];
      if (typeof value === 'boolean') fields[key] = value;
    }
    if (Object.keys(fields).length) out.fur = fields;
  }
  return Object.keys(out).length && new TextEncoder().encode(JSON.stringify(out)).length <= localPlazaLimit ? out : undefined;
}
