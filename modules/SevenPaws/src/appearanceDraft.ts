import type { CustomCat } from './types';

export function createAppearanceDraft(preset: { id: string; name: string; furColor: string; eyeColorTop: string; bellyBibColor?: string; stripeColor?: string }): CustomCat {
  return { id: `my-${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`, name: `我的${preset.name}`,
    fur: preset.furColor, patch: preset.bellyBibColor ?? '#f8f6ef', accent: preset.stripeColor ?? '#805a42',
    eye: preset.eyeColorTop, eye2: preset.eyeColorTop, pattern: 'bicolor', spots: [],
    kuro: { version: 1, preset: preset.id, collar: 'red', headphones: false } };
}

export function editAppearanceDraft(cat: CustomCat): CustomCat {
  const draft = structuredClone(cat);
  draft.eye2 ||= draft.eye;
  draft.kuro ??= { version: 1, preset: 'black', furColor: draft.fur, bellyBibColor: draft.patch,
    pawColor: draft.patch, maskColor: draft.patch, stripeColor: draft.accent, calicoPatchColor: draft.accent,
    eyeColorTop: draft.eye, rightEyeColorTop: draft.eye2, pattern: draft.pattern };
  // Old Box-only checkbox is retired; editing/saving uses the official configuration.
  delete draft.kuro.plushFur;
  return draft;
}

export function copyAppearanceDraft(cat: CustomCat): CustomCat {
  return { ...structuredClone(cat), id: `my-${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}` };
}

export function updateAppearanceDraft(draft: CustomCat, key: string, value: string | number | boolean): void {
  if ((key === 'character' && value === 'cat') ||
      (key === 'eyeCatchlightStyle' && value === 'auto') ||
      (key === 'tailStyle' && value === 'classic')) {
    delete draft.kuro![key];
  } else {
    draft.kuro![key] = value;
  }
  const legacy: Record<string, 'fur' | 'patch' | 'accent' | 'eye' | 'eye2'> = {
    furColor: 'fur', bellyBibColor: 'patch', stripeColor: 'accent', eyeColorTop: 'eye', rightEyeColorTop: 'eye2',
  };
  if (legacy[key] && typeof value === 'string') draft[legacy[key]] = value;
}
