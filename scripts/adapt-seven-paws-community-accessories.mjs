import fs from 'node:fs';
import path from 'node:path';

const dir = path.join(process.argv[2], 'src');
function adapt(file, edits) {
  const target = path.join(dir, file);
  let code = fs.readFileSync(target, 'utf8').replaceAll('\r\n', '\n');
  for (const [before, after, count = 1] of edits) {
    const matches = before instanceof RegExp ? [...code.matchAll(before)].length : code.split(before).length - 1;
    if (matches !== count) {
      throw new Error(`Community accessory adaptation anchor mismatch: ${file}: ${before}`);
    }
    code = code.replaceAll(before, () => after);
  }
  fs.writeFileSync(target, code);
}

adapt('glbCharacter3d.ts', [
  ['async function readPlazaGlb(', 'export async function readPlazaGlb('],
]);
adapt('wardrobeAccessories.ts', [
  ["import type { KuroCatEngine3D }", "import { readPlazaGlb } from './glbCharacter3d';\nimport type { KuroCatEngine3D }"],
  [/^  const communitySig = lo\.communitySlotAccessories\n[\s\S]*?^  const stickerSig =/gm,
    "  const communitySig = JSON.stringify(lo.communitySlotAccessories ?? null);\n  const stickerSig ="],
  ['const seq = ++this.glbLoadSeq;', 'const seq = this.glbLoadSeq;', 2],
  ['this.currentLoadout.communitySlotAccessories?.[slot]?.spec !== spec && seq !== this.glbLoadSeq',
    'seq !== this.glbLoadSeq', 2],
  ['      loader.load(\n        src,\n        (gltf) => {',
    '      void readPlazaGlb(src).then(data => loader.parseAsync(data, "")).then((gltf) => {'],
  ['        },\n        undefined,\n        () => {\n          // ignore network/parse errors gracefully\n        },\n      );',
    '      }).catch(() => undefined);'],
  ['  private rebuild(): void {', '  private rebuild(): void {\n    this.glbLoadSeq++;'],
  ['  public dispose(): void {', '  public dispose(): void {\n    this.glbLoadSeq++;'],
]);
