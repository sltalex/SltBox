export interface EffectCare { effect_counts?:Record<string,number>; effect?: string; effects?: string[]; impact?: string; cursor?: string; badge?: string }
export function ambientEffects(care?: EffectCare | null): string[] {
  return care?.effects ?? (care?.effect ? [care.effect] : []);
}
export function hasEquipment(care: EffectCare | null | undefined, kind: string, id: string): boolean {
  return kind === "effect" ? ambientEffects(care).includes(id) : care?.[kind as "impact" | "cursor" | "badge"] === id;
}
export function equipmentArgs(care: EffectCare, kind: string, id: string): Record<string, unknown> {
  const equipped = hasEquipment(care, kind, id);
  return kind === "effect" ? {slot: kind, item: id, enabled: !equipped} : {slot: kind, item: equipped ? "" : id};
}
