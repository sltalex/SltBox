import type {
  AccessoryPackageSpec, AccessorySlot, AccessoryTransform, CommunitySlotAccessory,
} from '../vendor/kurocat/src/wardrobeTypes';
import { asRecord, asset } from './plazaAppearance';

export const accessoryShortCode = /^KCA-[A-Z0-9-]{1,34}$/;
const color = /^#[0-9a-f]{6}$/i;

function number(value: unknown, min: number, max: number, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

export function accessoryColor(value: unknown) {
  return typeof value === 'string' && color.test(value) ? value : undefined;
}

export function accessoryTransform(value: unknown): AccessoryTransform | undefined {
  const raw = asRecord(value);
  if (raw) return { x: number(raw.x, -2, 2, 0), y: number(raw.y, -2, 2, 0), scale: number(raw.scale, .2, 3, 1) };
}

function vector(value: unknown, min: number, max: number): [number, number, number] | undefined {
  if (Array.isArray(value) && value.length === 3 && value.every(n => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max)) {
    return [value[0], value[1], value[2]];
  }
}

export function normalizeCommunitySpec(value: unknown, slot: AccessorySlot): AccessoryPackageSpec | undefined {
  const raw = asRecord(value);
  if (!raw || raw.slot !== slot) return;
  const { mode, anim } = raw;
  if (mode !== 'procedural_3d' && mode !== 'sticker_2d' && mode !== 'glb_3d') return;
  const spec: AccessoryPackageSpec = {
    slot, mode, defaultColor: accessoryColor(raw.defaultColor), defaultAccent: accessoryColor(raw.defaultAccent),
    transform: accessoryTransform(raw.transform),
    ...(anim === 'none' || anim === 'float' || anim === 'sway' || anim === 'spin' ? { anim } : {}),
  };
  if (mode === 'procedural_3d') {
    type Primitive = NonNullable<AccessoryPackageSpec['procedural3d']>['primitives'][number];
    const data = asRecord(raw.procedural3d)?.primitives;
    if (!Array.isArray(data) || data.length === 0 || data.length > 96) return;
    const primitives: Primitive[] = [];
    for (const value of data) {
      const item = asRecord(value);
      if (!item || !['sphere','ellipsoid','box','roundedBox','cylinder','cone','torus','capsule'].includes(String(item.shape))) continue;
      const pos = vector(item.pos, -8, 8), scale = vector(item.scale, .001, 8), rot = vector(item.rot, -20, 20);
      const tint = accessoryColor(item.color);
      if (!pos || !scale || !tint) continue;
      primitives.push({
        shape: item.shape as Primitive['shape'], pos, scale, rot, color: tint,
        emissive: accessoryColor(item.emissive), roughness: number(item.roughness, 0, 1, .6),
      });
    }
    if (!primitives.length) return;
    spec.procedural3d = { primitives };
  } else {
    const model = mode === 'glb_3d';
    const item = asRecord(model ? raw.glb : raw.sticker);
    const ref = asset(item, model);
    if (!item || !ref) return;
    const placement = { ...ref, scale: number(item.scale, .05, 5, 1),
      offsetX: number(item.offsetX, -2, 2, 0), offsetY: number(item.offsetY, -2, 2, 0) };
    if (model) spec.glb = {
      ...placement, offsetZ: number(item.offsetZ, -2, 2, 0), facingYaw: number(item.facingYaw, -7, 7, 0),
    };
    else spec.sticker = placement;
  }
  return spec;
}

export function normalizeCommunityAccessory(value: unknown, slot: AccessorySlot): CommunitySlotAccessory | undefined {
  const raw = asRecord(value);
  if (!raw || typeof raw.id !== 'string' || !/^community:[\w-]{1,64}$/.test(raw.id)) return;
  const spec = normalizeCommunitySpec(raw.spec, slot);
  if (!spec) return;
  const code = typeof raw.shortCode === 'string' ? raw.shortCode.toUpperCase() : '';
  return { id: raw.id, name: typeof raw.name === 'string' ? raw.name.trim().slice(0, 32) || raw.id : raw.id,
    shortCode: accessoryShortCode.test(code) ? code : undefined, spec };
}

