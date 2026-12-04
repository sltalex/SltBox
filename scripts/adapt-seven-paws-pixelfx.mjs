import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const file of ['catEngine.ts', 'catEngine3d.ts']) {
  const target = path.join(root, 'modules/SevenPaws/vendor/kurocat/src', file);
  let source = fs.readFileSync(target, 'utf8').replaceAll('\r\n', '\n');
  const replace = (before, after) => {
    if (!source.includes(before)) throw Error(`PixelFX adapter no longer matches ${file}: ${before.slice(0, 100)}`);
    source = source.replace(before, after);
  };
  replace('  public showKeyBubbles = true;', `  public boxKeyLanding?: (x: number, y: number) => void;
  public showKeyBubbles = true;`);
  if (file === 'catEngine3d.ts') {
    replace('this.boxLanding.land(this.desk.keyTopWorld(strike.id, new THREE.Vector3()), t);', `const impactPosition = this.desk.keyTopWorld(strike.id, new THREE.Vector3());
      this.boxLanding.land(impactPosition, t);
      const screen = impactPosition.clone().project(this.camera);
      this.boxKeyLanding?.((screen.x + 1) / 2, (1 - screen.y) / 2);`);
  } else {
    replace('  public boxKeyLanding?:', `  private boxPendingLandings: { x: number; y: number; at: number }[] = [];
  private boxQueueLanding(x: number, y: number): void {
    if (this.boxPendingLandings.length >= 32) this.boxPendingLandings.shift();
    this.boxPendingLandings.push({ x, y, at: this.elapsed + .08 });
  }
  public boxKeyLanding?:`);
    replace('    chosen.target = clampedTarget;', '    chosen.target = clampedTarget; this.boxQueueLanding(clampedTarget.x, clampedTarget.y);');
    replace('      this.catTail.targetY = clampedTailPt.y;', '      this.catTail.targetY = clampedTailPt.y; this.boxQueueLanding(clampedTailPt.x, clampedTailPt.y);');
    replace('  public boxClearKeyboard(): void {', '  public boxClearKeyboard(): void { this.boxPendingLandings.length = 0;');
    replace('  private render(): void {', `  private render(): void {
    const viewport = this.getViewportTransform();
    for (const hit of this.boxPendingLandings) if (this.elapsed >= hit.at && !this.privacyMode && this.peekAmount < .35) {
      this.boxKeyLanding?.((viewport.offsetX + hit.x * viewport.uniformScale) / this.canvas.width,
        (viewport.offsetY + hit.y * viewport.uniformScale) / this.canvas.height);
    }
    this.boxPendingLandings = this.boxPendingLandings.filter(hit => this.elapsed < hit.at);`);
  }
  fs.writeFileSync(target, source);
}
