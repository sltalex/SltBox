import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendor = path.join(root, 'modules/SevenPaws/vendor/kurocat/src');
function edit(file, run) {
  const target = path.join(vendor, file);
  let source = fs.readFileSync(target, 'utf8').replaceAll('\r\n', '\n');
  run((before, after) => {
    if (!source.includes(before)) throw Error(`Cursor adapter anchor changed: ${file}: ${before}`);
    source = source.replace(before, after);
  });
  fs.writeFileSync(target, source);
}
for (const file of ['catEngine.ts', 'catEngine3d.ts']) {
  const is3d = file === 'catEngine3d.ts';
  edit(file, replace => {
    replace('public showKeyBubbles = true;', `public showKeyBubbles = true;
  private boxCursor: ReturnType<typeof cursorFollow> | null = null;
  public boxFollowPointer(x: number, y: number): void {
    const next = cursorFollow(x, y${is3d ? ', .49, .37' : ', this.catCenterX / this.logicalW, (this.catTopY + .24 * this.catHeight) / this.logicalH'}, this.boxCursor);
    this.boxCursor = next;
    ${is3d ? 'this.lastCursorRelX = x; this.lastCursorRelY = y;' : 'this.cursorRelX = x; this.cursorRelY = y;'}
    this.onGlobalMouseMove(next.mouseX, next.mouseY);
    ${is3d ? 'this.wakeRendering();' : 'this.wakeAmbient(performance.now());'}
  }`);
    replace("import { socialPawPose", "import { cursorFollow } from '../../../src/pet/cursorFollow';\nimport { socialPawPose");
    if (is3d) {
      replace('    const eyeDx = (this.lastCursorRelX - 0.49) * 2;', `    if (this.boxCursor) {
      this.lastCursorRelX = this.boxCursor.x; this.lastCursorRelY = this.boxCursor.y;
    }
    const eyeDx = (this.lastCursorRelX - 0.49) * 2;`);
      replace('    this.headRot.pitch = this.sPitch.step(targetPitch, dt);', `    if (this.boxCursor && !this.privacyMode && !this.asleep && !this.treatActive && scruff < .1 && peek < .1) {
      targetGazeX = this.boxCursor.gazeX;
      targetGazeY = -this.boxCursor.gazeY;
      targetYaw = targetGazeX * .30;
      targetPitch = -.04 - targetGazeY * .18;
      targetRoll += targetGazeX * .06;
    }
    this.headRot.pitch = this.sPitch.step(targetPitch, dt);`);
      replace('    this.bend.x = this.sShift.step(targetShift * peekCalm, dt) * peekCalm;', `    if (this.boxCursor && !this.privacyMode && !this.asleep && scruff < .1 && !this.treatActive) targetShift += this.boxCursor.lean;
    this.bend.x = this.sShift.step(targetShift * peekCalm, dt) * peekCalm;`);
      replace('      const reach = arm.shoulder.distanceTo(arm.hand);', `      // Share the reach with the torso; keep the mouse paw plush at distant cursor positions.
      if (onMouse && !this.treatActive && scruff < .1) {
        this.tmpV2.copy(arm.hand).sub(arm.shoulder).clampLength(0, 1.12);
        arm.hand.copy(arm.shoulder).add(this.tmpV2);
        pawTrack.pos.copy(arm.hand);
      }
      const reach = arm.shoulder.distanceTo(arm.hand);`);
    } else {
      replace("targetLean = this.rightPaw.mode === 'poke'\n        ? -0.52 + mouseSweepBias\n        : -0.96 + mouseSweepBias;", `const mouseSide = this.boxLeftMouse ? -1 : 1;
      targetLean = mouseSide * ((this.boxLeftMouse ? this.rightPaw : this.leftPaw).mode === 'poke' ? .52 : .72) + mouseSweepBias;`);
      replace('    const eyeRefRelX = this.catCenterX / this.logicalW;', `    if (this.boxCursor) { this.cursorRelX = this.boxCursor.x; this.cursorRelY = this.boxCursor.y; }
    const eyeRefRelX = this.catCenterX / this.logicalW;`);
      replace('    this.eyeLookX = Math.max(-1.05,', `    if (this.boxCursor && !this.privacyMode && !this.asleep && !this.treatActive && scruffClamped < .1 && !peekWanted) {
      targetGazeX = this.boxCursor.gazeX; targetGazeY = this.boxCursor.gazeY;
    }
    this.eyeLookX = Math.max(-1.05,`);
      replace('    this.spineLean = this.spineLeanSpring.step(targetLean * peekCalm, dt);', `    if (this.boxCursor && !this.privacyMode && !this.asleep && !this.treatActive && !peekWanted) targetLean += this.boxCursor.lean * 1.4;
    this.spineLean = this.spineLeanSpring.step(targetLean * peekCalm, dt);`);
      replace("(this.catBreed === 'dafeiyu' ? 14 : 20)", "(this.catBreed === 'dafeiyu' ? 22 : 32)");
      replace("(this.catBreed === 'dafeiyu' ? 11 : 18)", "(this.catBreed === 'dafeiyu' ? 17 : 27)");
    }
  });
}
edit('keyboard3d.ts', replace => replace('this.mouseTarget.set((cx - 0.5) * 0.22, 0, (cy - 0.5) * 0.14);',
  'this.mouseTarget.set((cx - 0.5) * 0.40, 0, (cy - 0.5) * 0.26);'));
