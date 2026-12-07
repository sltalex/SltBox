import test from 'node:test';
import assert from 'node:assert/strict';
import { getKeyboardLayout, normalizeKeyboardLayout, resolveKeyByVk } from '../vendor/kurocat/src/keyboardLayout.ts';
import { keyCodeToVk } from '../src/pet/kuroAppearance.ts';
import { KeyStrikeFeedback } from '../src/pet/keyStrikeFeedback.ts';

const layout = getKeyboardLayout('87');
const key = (id: string) => {
  const found = layout.keys.find(k => k.id === id);
  assert.ok(found, `missing ${id}`);
  return found;
};

test('ANSI TKL has exactly 87 non-overlapping keys inside its case', () => {
  assert.equal(normalizeKeyboardLayout('87'), '87');
  assert.equal(normalizeKeyboardLayout('invalid'), '65');
  assert.equal(layout.id, '87');
  assert.equal(layout.keys.length, 87);
  assert.equal(new Set(layout.keys.map(k => k.id)).size, 87);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(row => layout.keys.filter(k => k.row === row).length), [16, 17, 17, 13, 13, 11]);
  const vkOwners = new Set<number>();
  for (const spec of layout.keys) {
    assert.ok(spec.uStart >= 0 && spec.uStart + spec.uWidth <= layout.totalUnits);
    assert.ok((spec.rowY ?? spec.row) + (spec.rowSpan ?? 1) <= layout.totalRows);
    for (const vk of spec.vkCodes) {
      assert.equal(vkOwners.has(vk), false, `duplicate VK ${vk}`);
      vkOwners.add(vk);
      assert.equal(resolveKeyByVk(vk, '87')?.id, spec.id);
    }
    for (const other of layout.keys) {
      if (spec === other) continue;
      const overlapX = Math.min(spec.uStart + spec.uWidth, other.uStart + other.uWidth) - Math.max(spec.uStart, other.uStart);
      const overlapY = Math.min((spec.rowY ?? spec.row) + (spec.rowSpan ?? 1), (other.rowY ?? other.row) + (other.rowSpan ?? 1)) - Math.max(spec.rowY ?? spec.row, other.rowY ?? other.row);
      assert.ok(overlapX <= 0 || overlapY <= 0, `${spec.id} overlaps ${other.id}`);
    }
  }
  assert.ok(!layout.keys.some(k => k.id.startsWith('np_')));
  for (const vk of [0x60, 0x69, 0x6a, 0x6b, 0x90, 0x10d]) assert.equal(resolveKeyByVk(vk, '87'), null);
});

test('F-row groups, two-by-three navigation island and inverted-T arrows retain standard spacing', () => {
  assert.ok(key('f1').uStart > key('esc').uStart + key('esc').uWidth);
  assert.ok(key('f5').uStart > key('f4').uStart + 1);
  assert.ok(key('f9').uStart > key('f8').uStart + 1);
  for (const [upper, lower] of [['ins', 'del'], ['home', 'end'], ['pgup', 'pgdn']]) {
    assert.equal(key(upper).uStart, key(lower).uStart);
    assert.equal(key(lower).row, key(upper).row + 1);
  }
  assert.equal(key('up').uStart, key('down').uStart);
  assert.equal(key('up').row, key('down').row - 1);
  assert.equal(key('left').uStart + 1, key('down').uStart);
  assert.equal(key('down').uStart + 1, key('right').uStart);
  assert.equal(key('left').row, key('right').row);
  assert.ok(key('up').row > key('del').row + 1);
  assert.equal(key('enter').uWidth, 2.25);
  assert.equal(key('lshift').uWidth, 2.25);
});

test('physical function, navigation, menu and modifier keys reach their own caps and release after a chord', () => {
  const codes = ['F1', 'F12', 'PrintScreen', 'ScrollLock', 'Pause', 'Insert', 'Delete', 'Home', 'End', 'PageUp', 'PageDown',
    'ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight', 'ContextMenu', 'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight'];
  const feedback = new KeyStrikeFeedback();
  const expected: string[] = [];
  for (const code of codes) {
    const vk = keyCodeToVk(code);
    assert.notEqual(vk, undefined, code);
    const spec = resolveKeyByVk(vk!, '87');
    assert.ok(spec, code);
    expected.push(spec.id);
    feedback.press(spec.id, spec.bubble, 1, .064);
    feedback.release(spec.id);
  }
  const landed: string[] = [], released: string[] = [];
  feedback.update(.065, strike => landed.push(strike.id), id => released.push(id));
  assert.deepEqual(landed.sort(), expected.sort());
  feedback.update(.2, () => {}, id => released.push(id));
  assert.deepEqual(released.sort(), expected.sort());
  assert.equal(feedback.strikes.length, 0);
});

test('existing layouts keep their original definitions', () => {
  assert.equal(getKeyboardLayout('98').keys.length, 98);
  assert.equal(getKeyboardLayout('108').keys.length, 108);
  assert.equal(getKeyboardLayout('65').totalRows, 5);
  assert.equal(resolveKeyByVk(0x70, '65')?.id, '1');
  assert.equal(resolveKeyByVk(0x70, '87')?.id, 'f1');
});
