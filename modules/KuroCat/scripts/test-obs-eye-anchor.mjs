import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeAnchoredScreenGaze,
  mapScreenCursorToAnchoredRel,
  normalizeObsEyeAnchor,
  obsEyeAnchorCoords,
  parseObsEyeAnchor,
} from '../src/obsEyeAnchor.ts';

test('#218 obsEyeAnchor: parses URL query & setting aliases safely', () => {
  assert.equal(parseObsEyeAnchor('bottom-left'), 'bottom-left');
  assert.equal(parseObsEyeAnchor('BL'), 'bottom-left');
  assert.equal(parseObsEyeAnchor('bottom_left'), 'bottom-left');
  assert.equal(parseObsEyeAnchor('lower left'), 'bottom-left');
  assert.equal(parseObsEyeAnchor('bottom-right'), 'bottom-right');
  assert.equal(parseObsEyeAnchor('br'), 'bottom-right');
  assert.equal(parseObsEyeAnchor('top-left'), 'top-left');
  assert.equal(parseObsEyeAnchor('tl'), 'top-left');
  assert.equal(parseObsEyeAnchor('top-right'), 'top-right');
  assert.equal(parseObsEyeAnchor('tr'), 'top-right');
  assert.equal(parseObsEyeAnchor('left'), 'left');
  assert.equal(parseObsEyeAnchor('right'), 'right');
  assert.equal(parseObsEyeAnchor('top'), 'top');
  assert.equal(parseObsEyeAnchor('bottom'), 'bottom');
  assert.equal(parseObsEyeAnchor('auto'), 'center');
  assert.equal(parseObsEyeAnchor('unknown'), null);
  assert.equal(normalizeObsEyeAnchor('unknown'), 'center');
  assert.equal(normalizeObsEyeAnchor(undefined), 'center');
});

test('#218 obsEyeAnchor: bottom-left cat looks right & up into game instead of left border', () => {
  const bl = obsEyeAnchorCoords('bottom-left');
  // Cursor at left-third of screen (0.30, 0.50) is STILL to the right of a bottom-left overlay
  const leftThird = computeAnchoredScreenGaze(0.30, 0.50, bl);
  assert.ok(leftThird.gx > 0.25, `expected rightward gaze into game, got ${leftThird.gx}`);
  assert.ok(leftThird.gyUp > 0.25 && leftThird.gyDown < -0.25);

  // Cursor at center of game (0.50, 0.50) -> warm look up-right into the stream
  const gameCenter = computeAnchoredScreenGaze(0.50, 0.50, bl);
  assert.ok(gameCenter.gx > 0.55 && gameCenter.gx < 0.85, `got gx=${gameCenter.gx}`);
  assert.ok(gameCenter.gyUp > 0.35 && gameCenter.gyUp < 0.65, `got gyUp=${gameCenter.gyUp}`);

  // Cursor at far top-right (0.95, 0.05) -> strong right, capped gentle upward gaze (no eye-roll)
  const farTopRight = computeAnchoredScreenGaze(0.95, 0.05, bl);
  assert.ok(farTopRight.gx > 0.85);
  assert.ok(farTopRight.gyUp > 0.55 && farTopRight.gyUp <= 0.78, `got gyUp=${farTopRight.gyUp}`);

  // Cursor directly above cat (0.14, 0.50) -> neutral horizontal gaze (not staring off left border)
  const directlyAbove = computeAnchoredScreenGaze(bl.x, 0.50, bl);
  assert.ok(Math.abs(directlyAbove.gx) < 1e-9);
  assert.ok(directlyAbove.gyUp > 0.3);

  // Cursor at tiny left margin next to cat (0.02, 0.82) -> gentle left glance, never extreme
  const tinyLeft = computeAnchoredScreenGaze(0.02, 0.82, bl);
  assert.ok(tinyLeft.gx < 0 && tinyLeft.gx > -0.35, `got gx=${tinyLeft.gx}`);
});

test('#218 obsEyeAnchor: horizontal/vertical mirror symmetry and center backward compatibility', () => {
  const center = computeAnchoredScreenGaze(0.5, 0.5, obsEyeAnchorCoords('center'));
  assert.equal(center.gx, 0);
  assert.equal(center.gyUp, 0);
  assert.equal(center.gyDown, 0);

  const bl = computeAnchoredScreenGaze(0.5, 0.5, obsEyeAnchorCoords('bottom-left'));
  const br = computeAnchoredScreenGaze(0.5, 0.5, obsEyeAnchorCoords('bottom-right'));
  assert.ok(Math.abs(bl.gx + br.gx) < 1e-9);
  assert.ok(Math.abs(bl.gyUp - br.gyUp) < 1e-9);

  const tl = computeAnchoredScreenGaze(0.5, 0.5, obsEyeAnchorCoords('top-left'));
  const tr = computeAnchoredScreenGaze(0.5, 0.5, obsEyeAnchorCoords('top-right'));
  assert.ok(tl.gx > 0.5 && tl.gyDown > 0.4);
  assert.ok(Math.abs(tl.gx + tr.gx) < 1e-9);
  assert.ok(Math.abs(tl.gyDown - tr.gyDown) < 1e-9);

  // Virtual cursor projection for 2D DaFeiYu / cross-huff respects anchor
  const rel = mapScreenCursorToAnchoredRel(0.5, 0.5, obsEyeAnchorCoords('bottom-left'));
  assert.ok(rel.relX > 0.8 && rel.relY < 0.25);
});
