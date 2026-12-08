import type { NameTagMaterial } from './catNameTag';

function escAttr(val: string): string {
  return val.replace(/[^#a-zA-Z0-9(),.%\s-]/g, '');
}

const COLLAR_COLORS: Record<string, { strap: string; stroke: string; bell: string }> = {
  none: { strap: '#3a4152', stroke: '#555f76', bell: '#68738c' },
  red: { strap: '#e1424c', stroke: '#9f202a', bell: '#f4c84a' },
  blue: { strap: '#3f8cff', stroke: '#2359b3', bell: '#f4c84a' },
  pink: { strap: '#f272ad', stroke: '#b53f79', bell: '#ffe07c' },
  green: { strap: '#43cb77', stroke: '#24864b', bell: '#f4c84a' },
};

export function renderBuiltInCollarSvg(color: 'none' | 'red' | 'blue' | 'pink' | 'green'): string {
  const pal = COLLAR_COLORS[color] ?? COLLAR_COLORS.none;
  const muted = color === 'none';
  return `<svg viewBox="0 0 64 64" width="100%" height="100%" aria-hidden="true">
    <path d="M10 26 Q32 42 54 26" fill="none" stroke="${pal.strap}" stroke-width="8.5" stroke-linecap="round" ${muted ? 'opacity="0.55"' : ''}/>
    <path d="M12 25 Q32 39.5 52 25" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="2" stroke-linecap="round"/>
    <circle cx="32" cy="43" r="9.5" fill="${pal.bell}" stroke="${pal.stroke}" stroke-width="2" ${muted ? 'opacity="0.55"' : ''}/>
    <line x1="25" y1="44" x2="39" y2="44" stroke="rgba(36,24,10,0.65)" stroke-width="2" stroke-linecap="round"/>
    <circle cx="32" cy="44" r="2.2" fill="rgba(36,24,10,0.75)"/>
    <circle cx="29" cy="39.5" r="2" fill="rgba(255,255,255,0.65)"/>
    ${muted ? '<line x1="14" y1="50" x2="50" y2="14" stroke="#8a93a8" stroke-width="3" stroke-linecap="round" opacity="0.75"/>' : ''}
  </svg>`;
}

const TAG_MAT_PALETTE: Record<NameTagMaterial, { fill: string; stroke: string; glint: string }> = {
  silver: { fill: '#cfd7e3', stroke: '#7f8ca0', glint: '#ffffff' },
  gold: { fill: '#e9c367', stroke: '#9f7827', glint: '#fff4cb' },
  rose: { fill: '#dfa69c', stroke: '#9a5d54', glint: '#ffe3dd' },
  cobalt: { fill: '#3d68c4', stroke: '#1d3a7d', glint: '#9cc2ff' },
  obsidian: { fill: '#2a2f3a', stroke: '#555e70', glint: '#8c99b2' },
  cream: { fill: '#f3ebd8', stroke: '#b8a88a', glint: '#ffffff' },
  crimson: { fill: '#be3438', stroke: '#77171b', glint: '#ff9c9e' },
};

export function renderBuiltInNameTagSvg(material: NameTagMaterial, active: boolean): string {
  const pal = TAG_MAT_PALETTE[material] ?? TAG_MAT_PALETTE.silver;
  return `<svg viewBox="0 0 64 64" width="100%" height="100%" aria-hidden="true">
    <circle cx="32" cy="14" r="4" fill="none" stroke="${pal.stroke}" stroke-width="2.4" ${active ? '' : 'opacity="0.5"'}/>
    <g ${active ? '' : 'opacity="0.5"'}>
      <path d="M12 37 C17 24, 34 21, 46 31 L55 24 L52 37 L55 50 L46 43 C34 53, 17 50, 12 37 Z" fill="${pal.fill}" stroke="${pal.stroke}" stroke-width="2.2" stroke-linejoin="round"/>
      <circle cx="21" cy="35" r="2.2" fill="${pal.stroke}"/>
      <path d="M27 32 Q34 29 41 33" fill="none" stroke="${pal.glint}" stroke-width="2.2" stroke-linecap="round" opacity="0.75"/>
    </g>
  </svg>`;
}

export function renderBuiltInHeadsetSvg(mode: 'off' | 'auto' | 'on'): string {
  const active = mode !== 'off';
  const leftGlow = mode === 'on' ? '#d4f044' : mode === 'auto' ? '#9fd952' : '#566075';
  const rightGlow = mode === 'on' ? '#52f7d4' : mode === 'auto' ? '#57c2b0' : '#566075';
  return `<svg viewBox="0 0 64 64" width="100%" height="100%" aria-hidden="true">
    <path d="M14 36 A18 19 0 0 1 50 36" fill="none" stroke="${active ? '#3a4357' : '#2f3545'}" stroke-width="6.5" stroke-linecap="round"/>
    <path d="M17 34 A15 16 0 0 1 47 34" fill="none" stroke="${active ? 'rgba(212,240,68,0.45)' : 'rgba(255,255,255,0.12)'}" stroke-width="1.8" stroke-linecap="round"/>
    <rect x="8" y="30" width="10" height="19" rx="5" fill="#232936" stroke="${leftGlow}" stroke-width="2.2"/>
    <rect x="46" y="30" width="10" height="19" rx="5" fill="#232936" stroke="${rightGlow}" stroke-width="2.2"/>
    <path d="M14 48 Q20 55 29 53" fill="none" stroke="${active ? '#8fa0ba' : '#535c6e'}" stroke-width="2.2" stroke-linecap="round"/>
    <circle cx="30" cy="53" r="2.3" fill="${leftGlow}"/>
  </svg>`;
}

/**
 * Lightweight 2D vector preview icons for all 17 official plaza accessories + headset,
 * tinted live with custom primary/accent colors (0 Three.js / 0 WebGL overhead).
 */
export function renderPlazaAccessorySvg(
  id: string,
  color?: string | null,
  accent?: string | null,
): string {
  const c = escAttr(color || '#3d2c5e');
  const a = escAttr(accent || '#f5c842');
  switch (id) {
    case 'witch-hat':
      return `<svg viewBox="0 0 100 100"><ellipse cx="50" cy="74" rx="40" ry="11" fill="${c}"/><path d="M26 72 Q42 36 62 18 Q68 46 74 72 Z" fill="${c}"/><path d="M29 64 Q50 70 71 64 L73 71 Q50 77 27 71 Z" fill="${a}"/><rect x="44" y="62" width="12" height="10" rx="2" fill="#ffe680"/></svg>`;
    case 'beret':
      return `<svg viewBox="0 0 100 100"><ellipse cx="50" cy="60" rx="37" ry="20" fill="${c}" transform="rotate(-10 50 60)"/><path d="M47 41 L51 30" stroke="${c}" stroke-width="5" stroke-linecap="round"/><circle cx="71" cy="56" r="5" fill="${a}"/></svg>`;
    case 'sprout':
      return `<svg viewBox="0 0 100 100"><path d="M50 82 Q47 58 50 38" stroke="#429b3b" stroke-width="6" fill="none" stroke-linecap="round"/><ellipse cx="34" cy="40" rx="18" ry="10" fill="${c}" transform="rotate(-24 34 40)"/><ellipse cx="66" cy="36" rx="18" ry="10" fill="${a}" transform="rotate(26 66 36)"/></svg>`;
    case 'halo':
      return `<svg viewBox="0 0 100 100"><ellipse cx="50" cy="50" rx="34" ry="13" fill="none" stroke="${c}" stroke-width="9"/><ellipse cx="50" cy="50" rx="34" ry="13" fill="none" stroke="${a}" stroke-width="3"/></svg>`;
    case 'straw-hat':
      return `<svg viewBox="0 0 100 100"><ellipse cx="50" cy="68" rx="42" ry="13" fill="${c}" stroke="#b89448" stroke-width="2"/><path d="M26 64 Q50 22 74 64 Z" fill="${c}"/><path d="M27 59 Q50 66 73 59 L74 65 Q50 72 26 65 Z" fill="${a}"/></svg>`;
    case 'fish-clip':
      return `<svg viewBox="0 0 100 100"><ellipse cx="44" cy="50" rx="25" ry="16" fill="${c}"/><polygon points="65,50 88,34 88,66" fill="${c}"/><circle cx="31" cy="46" r="4" fill="#18202c"/><circle cx="50" cy="50" r="5" fill="${a}"/></svg>`;
    case 'chef-hat':
      return `<svg viewBox="0 0 100 100"><rect x="26" y="54" width="48" height="24" rx="5" fill="${c}" stroke="#cbd3e0" stroke-width="2"/><circle cx="34" cy="44" r="16" fill="${c}"/><circle cx="50" cy="34" r="18" fill="${c}"/><circle cx="66" cy="44" r="16" fill="${c}"/></svg>`;
    case 'bucket-hat':
      return `<svg viewBox="0 0 100 100"><path d="M14 70 L28 34 L72 34 L86 70 Q50 78 14 70 Z" fill="${c}"/><rect x="24" y="54" width="52" height="7" rx="3" fill="${a}"/></svg>`;
    case 'pixel-shades':
      return `<svg viewBox="0 0 100 100"><rect x="10" y="38" width="80" height="8" fill="#111218"/><rect x="14" y="46" width="32" height="10" fill="#111218"/><rect x="19" y="56" width="22" height="8" fill="#111218"/><rect x="54" y="46" width="32" height="10" fill="#111218"/><rect x="59" y="56" width="22" height="8" fill="#111218"/><rect x="20" y="46" width="7" height="6" fill="#fff"/><rect x="27" y="52" width="7" height="6" fill="#fff"/><rect x="60" y="46" width="7" height="6" fill="#fff"/><rect x="67" y="52" width="7" height="6" fill="#fff"/></svg>`;
    case 'round-glasses':
      return `<svg viewBox="0 0 100 100"><circle cx="30" cy="52" r="18" fill="rgba(168,228,255,0.22)" stroke="#e6be5a" stroke-width="4"/><circle cx="70" cy="52" r="18" fill="rgba(168,228,255,0.22)" stroke="#e6be5a" stroke-width="4"/><path d="M48 52 Q50 45 52 52" fill="none" stroke="#e6be5a" stroke-width="4"/></svg>`;
    case 'heart-blush':
      return `<svg viewBox="0 0 100 100"><ellipse cx="30" cy="58" rx="14" ry="9" fill="#ff7fa8"/><ellipse cx="70" cy="58" rx="14" ry="9" fill="#ff7fa8"/><polygon points="50,24 54,36 66,40 54,44 50,56 46,44 34,40 46,36" fill="#ffe27a"/></svg>`;
    case 'red-bowtie':
      return `<svg viewBox="0 0 100 100"><polygon points="50,50 18,30 18,70" fill="${c}"/><polygon points="50,50 82,30 82,70" fill="${c}"/><circle cx="50" cy="50" r="10" fill="${a}"/></svg>`;
    case 'headset':
      return renderBuiltInHeadsetSvg('on');
    default:
      if (id.startsWith('community:')) {
        return `<svg viewBox="0 0 100 100"><path d="M18 68 L24 34 L40 50 L50 24 L60 50 L76 34 L82 68 Z" fill="${a}" stroke="${c}" stroke-width="4" stroke-linejoin="round"/><rect x="20" y="66" width="60" height="10" rx="4" fill="${c}"/><circle cx="50" cy="22" r="5" fill="#fff6c2"/></svg>`;
      }
      return `<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="24" fill="${c}" stroke="${a}" stroke-width="4"/></svg>`;
  }
}

/** Crisp cute vector fallback portrait for Naiwa (奶蛙) before 3D WebP snapshot caches */
export function renderNaiwaThumbSvg(): string {
  return `<svg viewBox="0 0 100 100" aria-hidden="true">
    <ellipse cx="50" cy="64" rx="33" ry="25" fill="#f8df49" stroke="#7a5a10" stroke-width="2.4"/>
    <ellipse cx="50" cy="70" rx="20" ry="14" fill="#fff7d6"/>
    <circle cx="34" cy="37" r="14" fill="#f8df49" stroke="#7a5a10" stroke-width="2.4"/>
    <circle cx="66" cy="37" r="14" fill="#f8df49" stroke="#7a5a10" stroke-width="2.4"/>
    <circle cx="34" cy="38" r="9.5" fill="#ffffff"/>
    <circle cx="66" cy="38" r="9.5" fill="#ffffff"/>
    <circle cx="35" cy="38.5" r="5.6" fill="#121318"/>
    <circle cx="65" cy="38.5" r="5.6" fill="#121318"/>
    <circle cx="33" cy="36" r="2" fill="#ffffff"/>
    <circle cx="63" cy="36" r="2" fill="#ffffff"/>
    <ellipse cx="26" cy="58" rx="6" ry="3.5" fill="#ff8a75" opacity="0.72"/>
    <ellipse cx="74" cy="58" rx="6" ry="3.5" fill="#ff8a75" opacity="0.72"/>
    <path d="M42 58 Q50 64 58 58" fill="none" stroke="#5c3c0a" stroke-width="2.4" stroke-linecap="round"/>
    <path d="M36 81 Q50 87 64 81" fill="none" stroke="#ff6e92" stroke-width="4.5" stroke-linecap="round"/>
  </svg>`;
}
