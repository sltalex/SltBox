import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendor = path.join(root, 'modules/SevenPaws/vendor/kurocat/src');
function adapt(file, before, after) {
  const target = path.join(vendor, file);
  const source = fs.readFileSync(target, 'utf8').replaceAll('\r\n', '\n');
  if (source.split(before).length !== 2) throw Error(`Desktop layout anchor changed: ${file}`);
  fs.writeFileSync(target, source.replace(before, after));
}

// Scale the actual board transform so ray picking, paw targets and landing effects
// continue to share the same world coordinates. Leave the mouse at its native size.
adapt('catEngine3d.ts', '  public setKeyboardConfig(', `  public boxApplyDesktopLayout(): void {
    this.desk.boardGroup.scale.set(0.90, 1, 0.90);
    this.desk.boardGroup.position.x = this.boxLeftMouse ? 0.24 : -0.24;
    this.homePos.x = this.boxLeftMouse ? 0.02 : 0.16;
    this.desk.deskGroup.updateMatrixWorld(true);
    this.wakeRendering();
  }
  public setKeyboardConfig(`);

// Layout values are reset by syncLayoutPositions before applying these factors,
// so repeated settings updates and switching sides never compound the scale.
adapt('catEngine.ts',
  '    this.peekTransform = this.computePeekTransform2D();\n  }\n\n  private resolveAppearance(',
  `    this.kbWidth *= 0.90;
    this.kbHeight *= 0.90;
    if (!this.boxLeftMouse) {
      this.mouseBaseX = this.logicalW - this.mouseBaseX;
      this.kbCenterX = this.logicalW - this.kbCenterX;
      this.catCenterX += 14;
    }
    this.peekTransform = this.computePeekTransform2D();
  }

  private resolveAppearance(`);
