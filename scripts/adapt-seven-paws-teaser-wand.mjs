import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Apply the v5.2.6 wand pose to the existing Box renderers after their other patches.
const target = join(process.argv[2], 'src');
function adapt(name, edit) {
  const path = join(target, name);
  let source = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  edit((before, after) => {
    if (!source.includes(before)) throw new Error(`${name}: missing wand integration point: ${before}`);
    source = source.replace(before, () => after);
  });
  writeFileSync(path, source);
}

const stateImport = "import type { TeaserWandVisualState } from '../../../src/teaserWandTypes';";
adapt('catEngine.ts', replace => {
  const state = '  public boxKeyLanding?: (x: number, y: number) => void;';
  replace(state, `${state}
  private boxWand: TeaserWandVisualState | null = null;
  public boxSetWand(state: TeaserWandVisualState): void {
    const starting = state.active && !this.boxWand;
    this.boxWand = state.active ? state : null;
    if (starting) this.wakeCat(performance.now(), 'gentle');
    this.wakeAction();
  }`);
  const sleep = '    const sleepAfterMs = this.boxSleepSeconds > 0 ? this.boxSleepSeconds * 1000 : Infinity;';
  replace(sleep, `    if (this.boxWand) { this.lastInputAt = now; this.idleAct = null; }
${sleep}`);
  const gaze = '    this.eyeLookX = Math.max(-1.05, Math.min(1.05, this.eyeXSpring.step(targetGazeX, dt)));';
  replace(gaze, `    if (this.boxWand) {
      targetGazeX = this.boxWand.gazeX;
      targetGazeY = -this.boxWand.gazeYUp;
    }
${gaze}`);
  const firstImport = "import { transparentPng } from './poseSnapshot';";
  replace(firstImport, `${stateImport}\n${firstImport}`);
});

adapt('catEngine3d.ts', replace => {
  const firstImport = "import { NightLamp3D } from './nightLamp3d';";
  replace(firstImport, `${stateImport}
import { TeaserWandPoseDriver } from '../../../src/teaserWandPose';
${firstImport}`);
  const state = '  public boxKeyLanding?: (x: number, y: number) => void;';
  replace(state, `${state}
  private boxWand: TeaserWandVisualState | null = null;
  private readonly boxWandPose = new TeaserWandPoseDriver();
  public boxSetWand(state: TeaserWandVisualState): void {
    const starting = state.active && !this.boxWand?.active;
    this.boxWand = state;
    if (starting) this.wake('gentle');
    this.wakeRendering();
  }`);
  const sleep = '    const sleepAfterSec = this.boxSleepSeconds > 0 ? this.boxSleepSeconds : Infinity;';
  replace(sleep, `    if (this.boxWand?.active) { this.lastInput = t; this.idleAct = null; }
${sleep}`);
  const bend = '    const scruffRotZ = clamp(scruff * this.scruffSwing * 0.21, -0.38, 0.38);';
  replace(bend, `    const wandPose = this.boxWand ? this.boxWandPose.step(this.boxWand, dt) : this.boxWandPose.pose;
    const wandWeight = wandPose.weight * (1 - peek);
    this.bend.x += wandPose.bendX * wandWeight;
    this.bend.z += wandPose.bendZ * wandWeight;
    this.bend.squash += wandPose.squash * wandWeight;
${bend}`);
  replace('      this.catRoot.position.set(baseRootX, baseRootY, baseRootZ);\n      this.catRoot.rotation.z = baseRotZ;',
    `      this.catRoot.position.set(baseRootX + wandPose.rootOffsetX * wandWeight, baseRootY + wandPose.rootOffsetY * wandWeight, baseRootZ);
      this.catRoot.rotation.z = baseRotZ + wandPose.rootRoll * wandWeight;`);
  const gaze = '    this.headRot.pitch = this.sPitch.step(targetPitch, dt);';
  replace(gaze, `    if (this.boxWand?.active) {
      targetGazeX = this.boxWand.gazeX;
      targetGazeY = this.boxWand.gazeYUp;
      targetYaw = targetGazeX * .22;
      targetPitch = -.04 - targetGazeY * .14;
      targetRoll = targetGazeX * .06;
    }
${gaze}`);
  const paws = '      if (activeForTreat) {\n        if (this.treatPhase';
  replace(paws, `      if (this.boxWand?.active && wandPose.pawActive && wandWeight > .05) {
        this.tmpPawLocal.set(
          (isLeft ? wandPose.pawLX : wandPose.pawRX) * tuckChubby,
          isLeft ? wandPose.pawLY : wandPose.pawRY,
          (isLeft ? wandPose.pawLZ : wandPose.pawRZ) * tuckChubby,
        );
        paw.pos.lerp(this.attachLocal(this.tmpPawLocal, this.tmpV1), approach(24, dt));
        paw.spring.x.copy(paw.pos);
        paw.spring.v.set(0, 0, 0);
        paw.last.copy(paw.pos);
        return;
      }

${paws}`);
});
