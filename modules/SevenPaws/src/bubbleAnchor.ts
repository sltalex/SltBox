export type AgentBubbleHeadwearTier = 'none' | 'crown' | 'hat' | 'tall';
export type AgentBubbleSkinProfile = 'cat' | 'plaza_3d' | 'plaza_sprite_2d';

export interface AgentBubbleAnchorInput {
  stageHeight: number;
  peekEdge: 'none' | 'left' | 'right';
  is3D: boolean;
  keyboardLayout: string;
  headphonesOn: boolean;
  catBreed: string;
  /** Top-of-head accessory clearance tier (Golden Crown, Plaza hats, fishing straw hat, tall wizard/chef/halo hats). */
  headwear?: AgentBubbleHeadwearTier;
  /** Distinguishes Plaza custom 3D / 2D characters from built-in parametric cats so every skin clears cleanly (#312). */
  skinProfile?: AgentBubbleSkinProfile;
}

export interface AgentBubbleAnchorResult {
  /** Desired CSS `bottom` distance from the window bottom edge so the lowest bubble hugs right above the pet/hat. */
  desiredBottomPx: number;
  /** Space already available inside the un-extended pet stage above the bottom-most bubble anchor (can be negative for tall hats). */
  builtInHeadroomPx: number;
}

/**
 * Computes the vertical bottom-anchor for the upward-stacking agent bubble container.
 * - Normal mode: clears ears / Naiwa's tall standing silhouette / Plaza custom skins / headphones / headwear with comfortable breathing room.
 * - Edge-peek mode (`left` / `right`): hugs just above the peeking head + any active headwear.
 * - Calibrated against live 3D camera framing (`catRoot.scale = 0.90`, `fov = 22°`, `el = 24.5°`) and clamped to
 *   `headTopFrac >= 0.04` so headwear never floats bubbles miles above the pet or pushes them off the top edge (#177, #312).
 */
export function computeAgentBubbleAnchor(input: AgentBubbleAnchorInput): AgentBubbleAnchorResult {
  const stageH = Math.max(1, input.stageHeight);
  const topMargin = 8;
  const gapAbovePet = Math.max(7, Math.min(12, Math.round(stageH * 0.024)));
  const isDafeiyu = input.catBreed === 'dafeiyu';
  const isNaiwa = input.catBreed === 'naiwa';
  const layout = input.keyboardLayout;
  const headwear: AgentBubbleHeadwearTier = input.headwear ?? 'none';
  const skinProfile: AgentBubbleSkinProfile = input.skinProfile ?? 'cat';

  let headTopFrac: number;
  if (input.peekEdge === 'left' || input.peekEdge === 'right') {
    headTopFrac = isDafeiyu ? 0.285 : isNaiwa ? 0.235 : 0.268;
  } else if (isDafeiyu) {
    headTopFrac = layout === '108' ? 0.195 : layout === '98' ? 0.205 : 0.215;
  } else if (isNaiwa) {
    // Standing 3D Naiwa frog reaches noticeably higher than a seated cat
    headTopFrac = layout === '108' ? 0.178 : layout === '98' ? 0.156 : 0.136;
  } else if (skinProfile === 'plaza_3d' && input.is3D) {
    // Plaza custom GLB / procedural 3D characters normalize to ~1.68 height on the desk
    headTopFrac = layout === '108' ? 0.190 : layout === '98' ? 0.170 : 0.150;
  } else if (skinProfile === 'plaza_sprite_2d' && !input.is3D) {
    // Plaza custom 2D layered sprites occupy a consistent upper silhouette inside the 2D canvas
    headTopFrac = layout === '108' ? 0.145 : layout === '98' ? 0.155 : 0.165;
  } else if (input.is3D) {
    if (layout === '108') headTopFrac = input.headphonesOn ? 0.215 : 0.238;
    else if (layout === '98') headTopFrac = input.headphonesOn ? 0.195 : 0.218;
    else headTopFrac = input.headphonesOn ? 0.175 : 0.198;
  } else {
    if (layout === '108') headTopFrac = input.headphonesOn ? 0.130 : 0.155;
    else if (layout === '98') headTopFrac = input.headphonesOn ? 0.142 : 0.168;
    else headTopFrac = input.headphonesOn ? 0.155 : 0.184;
  }

  // Lift bubble cleanly above Golden Crown / Santa Hat / Plaza hats / tall hats.
  // When headphones are already accounted for on a cat, headwear partly overlaps the headband arc
  // instead of stacking strictly on top of it.
  const hasCatHeadband = !isDafeiyu && !isNaiwa && skinProfile === 'cat' && input.headphonesOn;
  if (headwear === 'crown') {
    headTopFrac -= isNaiwa ? 0.060 : hasCatHeadband ? 0.044 : 0.056;
  } else if (headwear === 'hat') {
    headTopFrac -= isNaiwa ? 0.070 : hasCatHeadband ? 0.056 : 0.068;
  } else if (headwear === 'tall') {
    headTopFrac -= isNaiwa ? 0.098 : hasCatHeadband ? 0.084 : 0.098;
  }

  headTopFrac = Math.max(0.04, headTopFrac);
  const rawAnchorTopPx = Math.round(stageH * headTopFrac) - gapAbovePet;
  return {
    desiredBottomPx: Math.max(0, Math.round(stageH - rawAnchorTopPx)),
    builtInHeadroomPx: rawAnchorTopPx - topMargin,
  };
}
