import { BUILTIN_WEB_CATS } from '../../vendor/kurocat/src/builtinCats';
import type { CatSkinConfig } from '../../vendor/kurocat/src/catSkins';
import type { PlushFurConfig } from '../../vendor/kurocat/src/furShader3d';
import type { CustomCat } from '../types';
import { normalizePlazaExtras } from '../plazaAppearance';
import { COATS } from './coats';

// The defaults match KuroCat 5.2.2 FurShaderSystem, including its disabled default.
export const plushFurDefaults = {
  plushFurAmount: 0,
  plushFurRadius: 0.044,
  plushFurSilver: 0.85,
  plushFurGhost: 0.55,
  plushFurBelly: 0.65,
};

export function resolveAppearance(coat: string, cats: CustomCat[]): { skin: CatSkinConfig; collar: string; headphones: boolean; character: "cat" | "naiwa"; plushFur: PlushFurConfig | null } {
  const cat = cats.find(c => c.id === coat);
  const k = cat?.kuro;
  const presetId = typeof k?.preset === 'string' ? k.preset : coat === 'orange' ? 'orange-tabby' : coat;
  const preset = BUILTIN_WEB_CATS.find(c => c.id === presetId && c.id !== 'dafeiyu');
  let skin: CatSkinConfig = structuredClone(preset ?? BUILTIN_WEB_CATS[0]);
  if (!cat && !preset) {
    const old = COATS.find(c => c.id === coat) ?? COATS[0];
    skin = { ...skin, builtin: false, id: coat, name: old.name, furColor: old.fur, armColor: old.fur,
      earOuterColor: old.fur, tailColor: old.tail ?? old.fur, pawColor: old.paw, bellyBibColor: old.muzzle,
      stripeColor: old.stripe, maskColor: old.patchA, calicoPatchColor: old.patchB,
      eyeColorTop: old.eye, eyeColorBottom: old.eye, pattern: old.pattern === 'point' ? 'siamese' : old.pattern };
  }
  if (cat) {
    skin.id = cat.id; skin.name = cat.name;
    // Legacy values stay authoritative until a versioned appearance is explicitly saved.
    if (!k) skin = { ...skin, builtin: false, furColor: cat.fur, armColor: cat.fur, tailColor: cat.fur,
      earOuterColor: cat.fur, pawColor: cat.patch, bellyBibColor: cat.patch, stripeColor: cat.accent,
      maskColor: cat.patch, calicoPatchColor: cat.accent, eyeColorTop: cat.eye, eyeColorBottom: cat.eye,
      rightEyeColorTop: cat.eye2 || cat.eye, rightEyeColorBottom: cat.eye2 || cat.eye, pattern: cat.pattern };
    if (k) {
      const { version: _v, preset: _p, collar: _c, headphones: _h, character: _character,
        plushFur: _legacyFur, plushFurAmount: _amount, plushFurRadius: _radius, plushFurSilver: _silver,
        plushFurGhost: _ghost, plushFurBelly: _belly, plushFurToeColor: _toe,
        eyeCatchlightStyle, tailStyle, ...overrides } = k;
      Object.assign(skin, overrides);
      if (eyeCatchlightStyle === 'none' || eyeCatchlightStyle === 'single' ||
          eyeCatchlightStyle === 'double' || eyeCatchlightStyle === 'star') {
        skin.eyeCatchlightStyle = eyeCatchlightStyle;
        skin.builtin = false;
      }
      if (tailStyle === 'plume') {
        skin.tailStyle = tailStyle;
        skin.builtin = false;
      }
      if (Object.keys(overrides).length) skin.builtin = false;
      if (typeof k.furColor === 'string') for (const field of ['armColor','tailColor','earOuterColor','earTipColor','tailTipColor'] as const) skin[field] = k.furColor;
      if (typeof k.eyeColorTop === 'string') skin.eyeColorBottom = k.eyeColorTop;
      if (typeof k.rightEyeColorTop === 'string') skin.rightEyeColorBottom = k.rightEyeColorTop;
      if (typeof k.stripeColor === 'string') skin.furSecondaryColor = k.stripeColor;
    }
    Object.assign(skin, normalizePlazaExtras(cat.plaza)?.fur);
    // Preserve all old spots on disk; the upstream shader can display at most 16.
    skin.spots = cat.spots.slice(0, 16).map(s => ({ ...s, x: s.x * 2 - 1, y: s.y * 2 - 1,
      rx: s.rx * (s.part === 'head' ? 104 : 130), ry: s.ry * (s.part === 'head' ? 72 : 150), rotation: s.rotation * Math.PI / 180 }));
    if (skin.spots.length) skin.builtin = false;
  }
  const numeric = (key: keyof typeof plushFurDefaults, max = 1) => {
    const value = k?.[key];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max
      ? value : undefined;
  };
  const amount = numeric('plushFurAmount') ?? 0;
  const plushFur: PlushFurConfig | null = amount > .005 ? {
    amount,
    fluffRadius: numeric('plushFurRadius', .075),
    silverSheen: numeric('plushFurSilver'),
    ghostStripes: numeric('plushFurGhost'),
    bellyFrost: numeric('plushFurBelly'),
    toeColor: typeof k?.plushFurToeColor === 'string' && /^#[0-9a-f]{6}$/i.test(k.plushFurToeColor)
      ? k.plushFurToeColor : undefined,
  } : null;
  return { skin, collar: typeof k?.collar === 'string' ? k.collar : 'red', headphones: k?.headphones === true,
    character: k?.character === "naiwa" ? "naiwa" : "cat", plushFur };
}

export function keyCodeToVk(code: string): number | undefined {
  if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
  if (/^Digit[0-9]$/.test(code)) return code.charCodeAt(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return 111 + Number(code.slice(1));
  if (/^Numpad[0-9]$/.test(code)) return 96 + Number(code.slice(6));
  return ({ Space:32, Enter:13, NumpadEnter:0x10d, Backspace:8, Tab:9, Escape:27, ShiftLeft:160, ShiftRight:161,
    ControlLeft:162, ControlRight:163, AltLeft:164, AltRight:165, MetaLeft:91, MetaRight:92, CapsLock:20,
    ArrowLeft:37, ArrowUp:38, ArrowRight:39, ArrowDown:40, Delete:46, Insert:45, Home:36, End:35, PageUp:33, PageDown:34,
    Semicolon:186, Equal:187, Comma:188, Minus:189, Period:190, Slash:191, Backquote:192, BracketLeft:219, Backslash:220,
    BracketRight:221, Quote:222, NumpadMultiply:106, NumpadAdd:107, NumpadSubtract:109, NumpadDecimal:110, NumpadDivide:111,
    NumLock:144, ScrollLock:145, Pause:19, PrintScreen:44, ContextMenu:93 } as Record<string,number>)[code];
}
