import { meta as flies } from '../vendor/pixelfx/src/fx/weather/fireflies.js';
import { meta as sparks } from '../vendor/pixelfx/src/fx/impacts/hit-spark.js';
export const defaultEffectPalettes: Record<string, string[]> = {
  fireflies: [...flies.options.palette], hit_spark: [...sparks.options.palette],
};
export function validEffectPalette(item: string, value: unknown): value is string[] {
  return Array.isArray(value) && value.length === defaultEffectPalettes[item]?.length && value.every(color => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color));
}
export function effectPalette(item: string, palettes?: Record<string, string[]>): string[] {
  const value = palettes?.[item];
  return [...(validEffectPalette(item, value) ? value : defaultEffectPalettes[item] ?? [])];
}
