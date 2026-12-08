import type { CatSkinConfig } from './catSkins';

/**
 * Built-in skin preset for Naiwa (奶蛙 — 原创去奶龙化抽象大肚黄蛙 · 合规安全内置版).
 * 100% original chubby pear-shaped yellow meme frog:
 * - Vibrant lemon-yellow glossy skin (#f8df49 -> #e8b824)
 * - Plump jiggling cream-yellow belly (#fff7d6)
 * - Giant bulging glossy frog eyes, wide laughing frog mouth, slender 3-fingered arms,
 *   webbed frog feet, and a bouncy pink frog tongue for tail-key slaps.
 * - Zero dragon horns, zero dorsal spikes, zero dinosaur tail.
 */
export const NAIWA_SKIN_CONFIG: CatSkinConfig = {
  id: 'naiwa',
  name: '奶蛙',
  emoji: '',
  builtin: true,
  furColor: '#f8df49',
  furSecondaryColor: '#e8b824',
  outlineColor: '#7a5a10',
  legLineColor: 'rgba(138, 102, 16, 0.56)',
  pattern: 'bicolor',
  bellyBibColor: '#fff7d6',
  earOuterColor: '#f8df49',
  tailColor: '#ff6e92',
  tailTipColor: '#ff4f7b',
  tailFluffy: false,
  tailStripes: false,
  eyeColorTop: '#ffffff',
  eyeColorBottom: '#eef3f8',
  pupilColor: '#121318',
  eyeCatchlight: true,
  eyeRimColor: '#7a5a10',
  squintColor: '#5c4108',
  noseColor: '#c28b16',
  mouthColor: '#5c3c0a',
  blushColor: '#ff8a75',
  whiskerColor: 'rgba(138, 102, 16, 0.24)',
  armColor: '#f5d438',
  pawColor: '#e8a220',
  pawOutlineColor: '#7a5a10',
  accentColor: '#ffe14d',
  accentSideColor: '#d99f18',
  spots: [],
};

/**
 * Localized display names for Naiwa across all 9 shipped KuroCat locales.
 */
export const NAIWA_LOCALE_NAMES: Record<string, string> = {
  'zh-CN': '奶蛙',
  'zh-TW': '奶蛙',
  'en-US': 'Naiwa Frog',
  'ja-JP': 'ミルクガエル',
  'ko-KR': '나이와 개구리',
  'es-ES': 'Rana Naiwa',
  'pt-BR': 'Sapo Naiwa',
  'ru-RU': 'Лягушка Найва',
  'de-DE': 'Naiwa-Frosch',
};
