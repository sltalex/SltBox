import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizePlazaExtras } from '../src/plazaAppearance.ts';
import { importPlazaAppearance } from '../src/plazaImport.ts';

test('5.2.2 layered and chibi packages keep mouse pose and peripherals through a save round-trip', async () => {
  const { cat } = await importPlazaAppearance(JSON.stringify({
    characterKind: 'sprite_2d',
    title: '广场角色',
    sprite2d: {
      layers: {
        base: { assetId: 'chibi-base' },
        leftPawMouse: { assetId: 'chibi-grip', restDeg: 8, tapDeg: 2 },
      },
      showKuroKeyboard: false,
      mouse: { reachX: .25, reachY: -.2, bodyShiftRatio: 9, tiltDeg: -46 },
      animeChibi: { enabled: true, sleevePalette: { top: '#abcdef', mid: 'url(unsafe)' } },
      peripheralTheme: {
        keyboard: 'foundation_rgb', mouse: 'milktea_rgb', mouseBadgeDataUrl: 'data:image/png;base64,AAAA',
      },
    },
  }));
  const saved = normalizePlazaExtras(JSON.parse(JSON.stringify(cat.plaza)))?.sprite2d;
  assert.equal(saved?.layers.leftPawMouse?.url, 'http://cat.2leaves.cn/api/v1/assets/chibi-grip');
  assert.equal(saved?.layers.leftPawMouse?.tapDeg, 2);
  assert.equal(saved?.showKuroKeyboard, false);
  assert.deepEqual(saved?.mouse, { reachX: .25, reachY: -.2, bodyShiftRatio: .65, tiltDeg: -45 });
  assert.deepEqual(saved?.animeChibi, { enabled: true, sleevePalette: { top: '#abcdef' } });
  assert.deepEqual(saved?.peripheralTheme, {
    keyboard: 'foundation_rgb', mouse: 'milktea_rgb', mouseBadgeDataUrl: 'data:image/png;base64,AAAA',
  });
});

test('5.2.2 procedural and GLB packages retain the authored keyboard visibility', () => {
  const plaza = normalizePlazaExtras({
    procedural3d: {
      primitives: [{ shape: 'sphere', mount: 'body', pos: [0, 0, 0], scale: [1, 1, 1], color: '#ffffff' }],
      accentColor: '#010203', outlineColor: '#aabbcc', showKuroKeyboard: false,
    },
    glb3d: { assetId: 'plaza-rig', showKuroKeyboard: false },
  });
  assert.equal(plaza?.procedural3d?.accentColor, '#010203');
  assert.equal(plaza?.procedural3d?.outlineColor, '#aabbcc');
  assert.equal(plaza?.procedural3d?.showKuroKeyboard, false);
  assert.equal(plaza?.glb3d?.showKuroKeyboard, false);
});
