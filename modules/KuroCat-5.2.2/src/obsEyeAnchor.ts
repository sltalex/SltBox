export type ObsEyeAnchor =
  | 'center'
  | 'bottom-left'
  | 'bottom-right'
  | 'top-left'
  | 'top-right'
  | 'left'
  | 'right'
  | 'top'
  | 'bottom';

export interface ScreenGazeAnchorPoint {
  x: number;
  y: number;
}

export const DEFAULT_OBS_EYE_ANCHOR: ObsEyeAnchor = 'center';

const ANCHOR_COORDS: Record<ObsEyeAnchor, ScreenGazeAnchorPoint> = {
  center: { x: 0.5, y: 0.5 },
  'bottom-left': { x: 0.14, y: 0.82 },
  'bottom-right': { x: 0.86, y: 0.82 },
  'top-left': { x: 0.14, y: 0.18 },
  'top-right': { x: 0.86, y: 0.18 },
  left: { x: 0.14, y: 0.5 },
  right: { x: 0.86, y: 0.5 },
  top: { x: 0.5, y: 0.18 },
  bottom: { x: 0.5, y: 0.82 },
};

/**
 * Parses an OBS / Live Capture eye-tracking anchor from settings or URL query params
 * (`?anchor=left`, `?pos=bottom-left`, `?eyeAnchor=top-right`, etc.).
 */
export function parseObsEyeAnchor(raw: string | null | undefined): ObsEyeAnchor | null {
  if (typeof raw !== 'string') return null;
  const norm = raw.trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (!norm) return null;
  switch (norm) {
    case 'center':
    case 'centre':
    case 'middle':
    case 'auto':
    case 'default':
    case 'screen':
      return 'center';
    case 'bottom-left':
    case 'bottomleft':
    case 'lower-left':
    case 'lowerleft':
    case 'bl':
      return 'bottom-left';
    case 'bottom-right':
    case 'bottomright':
    case 'lower-right':
    case 'lowerright':
    case 'br':
      return 'bottom-right';
    case 'top-left':
    case 'topleft':
    case 'upper-left':
    case 'upperleft':
    case 'tl':
      return 'top-left';
    case 'top-right':
    case 'topright':
    case 'upper-right':
    case 'upperright':
    case 'tr':
      return 'top-right';
    case 'left':
    case 'mid-left':
    case 'middle-left':
    case 'l':
      return 'left';
    case 'right':
    case 'mid-right':
    case 'middle-right':
    case 'r':
      return 'right';
    case 'top':
    case 'top-center':
    case 'top-middle':
    case 't':
      return 'top';
    case 'bottom':
    case 'bottom-center':
    case 'bottom-middle':
    case 'b':
      return 'bottom';
    default:
      return null;
  }
}

export function normalizeObsEyeAnchor(raw: string | null | undefined): ObsEyeAnchor {
  return parseObsEyeAnchor(raw) ?? DEFAULT_OBS_EYE_ANCHOR;
}

export function obsEyeAnchorCoords(anchor: ObsEyeAnchor): ScreenGazeAnchorPoint {
  const pt = ANCHOR_COORDS[anchor] ?? ANCHOR_COORDS.center;
  return { x: pt.x, y: pt.y };
}

/**
 * Resolves screen-basis eye gaze vector from global cursor `(nx, ny)` in `[0, 1] x [0, 1]`
 * relative to a screen anchor `(anchor.x, anchor.y)`.
 *
 * - `gx`: `-1..1` (+right)
 * - `gyDown`: `-1..1` (+down, for 2D canvas)
 * - `gyUp`: `-1..1` (+up, for 3D Three.js)
 *
 * When `anchor` is `(0.5, 0.5)`, reduces cleanly to symmetric center-screen tracking.
 * When anchored at an edge/corner (e.g. `bottom-left` `(0.14, 0.82)`), cursors across
 * the main scene/game look naturally inward (right & gently upward) without rolling eyes back.
 */
export function computeAnchoredScreenGaze(
  nx: number,
  ny: number,
  anchor: ScreenGazeAnchorPoint,
): { gx: number; gyDown: number; gyUp: number } {
  const safeNx = Number.isFinite(nx) ? nx : 0.5;
  const safeNy = Number.isFinite(ny) ? ny : 0.5;
  const ax = Math.max(0, Math.min(1, Number.isFinite(anchor.x) ? anchor.x : 0.5));
  const ay = Math.max(0, Math.min(1, Number.isFinite(anchor.y) ? anchor.y : 0.5));

  const dx = Math.max(-1.25, Math.min(1.25, (safeNx - ax) * 2));
  const dyDown = Math.max(-1.15, Math.min(1.15, (safeNy - ay) * 2));
  const gx = Math.tanh(dx * 1.15);
  // Keep upward gaze gentler so bottom-anchored cats never appear to roll their eyes back
  const gyDown = Math.tanh(dyDown * (dyDown < 0 ? 0.78 : 1.05));
  return { gx, gyDown, gyUp: gyDown === 0 ? 0 : -gyDown };
}

/**
 * Projects a global screen cursor `(nx, ny)` into virtual pet-window relative coords
 * centered around `anchor` (used by 2D DaFeiYu sprite eyes & cross-huff direction in OBS/Live).
 */
export function mapScreenCursorToAnchoredRel(
  nx: number,
  ny: number,
  anchor: ScreenGazeAnchorPoint,
): { relX: number; relY: number } {
  const safeNx = Number.isFinite(nx) ? nx : 0.5;
  const safeNy = Number.isFinite(ny) ? ny : 0.5;
  const ax = Math.max(0, Math.min(1, Number.isFinite(anchor.x) ? anchor.x : 0.5));
  const ay = Math.max(0, Math.min(1, Number.isFinite(anchor.y) ? anchor.y : 0.5));
  return {
    relX: 0.5 + (safeNx - ax),
    relY: 0.5 + (safeNy - ay),
  };
}
