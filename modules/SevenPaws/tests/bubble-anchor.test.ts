import test from 'node:test';
import assert from 'node:assert/strict';
import { desktopBubblePlacement } from '../src/desktopNotices.ts';

test('bubble placement raises above plaza headwear and grows for multiple reminders', () => {
  const plain = desktopBubblePlacement({ stageHeight: 396, noticesHeight: 32, renderMode:'3d',
    keyboardLayout:'65', breed:'black', headphonesOn:false, plaza3d:false, plazaSprite2d:false, headwear:'none' });
  const hat = desktopBubblePlacement({ stageHeight: 396, noticesHeight: 32, renderMode:'3d',
    keyboardLayout:'65', breed:'black', headphonesOn:true, plaza3d:true, plazaSprite2d:false, headwear:'tall' });
  const stacked = desktopBubblePlacement({ stageHeight: 396, noticesHeight: 150, renderMode:'3d',
    keyboardLayout:'65', breed:'black', headphonesOn:true, plaza3d:true, plazaSprite2d:false, headwear:'tall' });

  assert.ok(hat.bottom > plain.bottom, 'the bubble should clear tall headwear');
  assert.ok(stacked.headroom > hat.headroom, 'the window should grow for a taller bubble stack');
  assert.ok(stacked.headroom <= 360, 'window headroom remains bounded');
});

test('bubble placement selects the corresponding official 2D and plaza anchor profiles', () => {
  const plaza = desktopBubblePlacement({ stageHeight: 396, noticesHeight: 42, renderMode:'2d',
    keyboardLayout:'87', breed:'community-sprite', headphonesOn:false, plaza3d:false, plazaSprite2d:true, headwear:'hat' });
  const cat = desktopBubblePlacement({ stageHeight: 396, noticesHeight: 42, renderMode:'2d',
    keyboardLayout:'87', breed:'black', headphonesOn:false, plaza3d:false, plazaSprite2d:false, headwear:'hat' });

  assert.ok(Number.isFinite(plaza.bottom) && Number.isFinite(plaza.headroom));
  assert.notEqual(plaza.bottom, cat.bottom);
});
