import fs from 'node:fs';
import path from 'node:path';
const root = process.argv[2];
for (const [file, clock] of [['catEngine.ts', 'now'], ['catEngine3d.ts', 'nowMs']]) {
  const target = path.join(root, 'src', file);
  let source = fs.readFileSync(target, 'utf8');
  const fields = 'public showKeyBubbles = true;';
  const anchor = '    const frameId = this.rafId;';
  if (!source.includes(fields) || source.split(anchor).length !== 2) throw Error(`Missing runtime adaptation anchor: ${file}`);
  source = source.replace(fields, fields + '\n  public boxFrameCap = 60; private boxNextFrame = 0;');
  // Keep the action clock in real time even when six actors share a 10 FPS budget.
  if (file === 'catEngine3d.ts') source = source.replace('Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000))', 'Math.min(Math.max(0.05, 1 / this.boxFrameCap), Math.max(0.001, (nowMs - this.lastFrameMs) / 1000))');
  else source = source.replace("const maxDt = preTier === 'sleep' ? 0.55 : 0.05;", "const maxDt = preTier === 'sleep' ? 0.55 : Math.max(0.05, 1 / this.boxFrameCap);");
  source = source.replace(anchor, `    // Box's shared actor budget bounds draws independently of monitor refresh rate.
    const boxStep = 1000 / Math.max(10, Math.min(60, this.boxFrameCap));
    if (${clock} + 1 < this.boxNextFrame) {
      this.rafId = requestAnimationFrame(this.renderFrame); return;
    }
    this.boxNextFrame = this.boxNextFrame <= 0 || ${clock} - this.boxNextFrame > 100
      ? ${clock} + boxStep : this.boxNextFrame + boxStep;
${anchor}`);
  fs.writeFileSync(target, source);
}
