import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendor = path.join(root, 'modules/SevenPaws/vendor/kurocat/src');
function adapt(file, run) {
  const target = path.join(vendor, file);
  let source = fs.readFileSync(target, 'utf8').replaceAll('\r\n', '\n');
  run((before, after) => {
    if (!source.includes(before)) throw Error(`TKL layout anchor changed: ${file}: ${before}`);
    source = source.replaceAll(before, after);
  });
  fs.writeFileSync(target, source);
}

adapt('keyboardLayout.ts', replace => {
  replace("'65' | '98' | '108' | 'macbook'", "'65' | '87' | '98' | '108' | 'macbook'");
  replace("raw === '65' || raw === '98'", "raw === '65' || raw === '87' || raw === '98'");
  replace('export const KEYBOARD_KEYS = KEYBOARD_KEYS_65;', `// ANSI TKL retains the full-size main, F, navigation and inverted-T arrow
// clusters. The 17 numpad keys and four utility keys all start at NUM_X.
export const KEYBOARD_KEYS_87: KeySpec[] = KEYBOARD_KEYS_108
  .filter(key => key.uStart < NUM_X)
  .map(key => ({ ...key, vkCodes: [...key.vkCodes] }));

export const KEYBOARD_KEYS = KEYBOARD_KEYS_65;`);
  replace("  '98': {\n    id: '98',", "  '87': {\n    id: '87',\n    totalUnits: NAV_X + 3,\n    totalRows: 6.25,\n    keys: KEYBOARD_KEYS_87,\n  },\n  '98': {\n    id: '98',");
  replace("  '98': new Map<number, KeySpec>(),", "  '87': new Map<number, KeySpec>(),\n  '98': new Map<number, KeySpec>(),");
  replace("['65', '98', '108', 'macbook']", "['65', '87', '98', '108', 'macbook']");
});

adapt('catEngine.ts', replace => {
  // Use the six-row key spacing and wide-board paw/label rules for TKL too.
  replace("this.keyboardLayout === '98'", "(this.keyboardLayout === '98' || this.keyboardLayout === '87')");
  // The explicit TKL geometry branch below already handles this layout.
  replace("} else if ((this.keyboardLayout === '98' || this.keyboardLayout === '87')) {", "} else if (this.keyboardLayout === '98') {");
  replace("    if (this.keyboardLayout === '108') {\n      this.logicalW = 540;", `    if (this.keyboardLayout === '87') {
      this.logicalW = 460;
      this.logicalH = 450;
      this.catCenterX = 230;
      this.catTopY = 74;
      this.catBaseY = 300;
      this.kbCenterX = isBigFish ? 254 : 244;
      this.kbCenterY = 355;
      this.kbWidth = 322;
      this.kbHeight = 96;
      this.kbTiltRad = (2.8 * Math.PI) / 180;
      this.mouseBaseX = isBigFish ? 62 : 50;
      this.mouseBaseY = isBigFish ? 328 : 338;
    } else if (this.keyboardLayout === '108') {
      this.logicalW = 540;`);
});

adapt('dafeiyuRenderer.ts', replace => {
  replace("'65' | '98' | '108' | 'macbook'", "'65' | '87' | '98' | '108' | 'macbook'");
});

// Match the existing six-row cap size and camera margins, while board width
// comes from the narrower TKL layout. World-space picking and paw targets use it.
for (const file of ['keyboard3d.ts', 'catEngine3d.ts']) {
  adapt(file, replace => replace("layoutId === '98' ?", "(layoutId === '98' || layoutId === '87') ?"));
}
