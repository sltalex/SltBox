import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const file of ['catEngine.ts', 'catEngine3d.ts']) {
  const target = path.join(root, 'modules/SevenPaws/vendor/kurocat/src', file);
  let source = fs.readFileSync(target, 'utf8').replaceAll('\r\n', '\n');
  const replace = (before, after) => {
    if (!source.includes(before)) throw Error(`Social adapter no longer matches ${file}: ${before.slice(0, 100)}`);
    source = source.replace(before, after);
  };
  source = `import { socialPawPose, yarnPlayPose, type SocialGesture } from '../../../src/pet/socialGesture';\n` + source;
  replace('  public showKeyBubbles = true;', `  public boxSocialGesture: SocialGesture | null = null;
  public boxPlaySocial(kind: 'wave' | 'highfive' | 'play', elapsed: number, side: number): void {
    this.triggerWakeDemo();
    this.boxSocialGesture = { kind, started: this.elapsed - elapsed, side: side < 0 ? -1 : 1 };
  }
  public showKeyBubbles = true;`);
  if (file === 'catEngine3d.ts') {
    source = `import { YarnToy3D } from '../../../src/pet/yarnToy3d';\n` + source;
    replace('  public boxSocialGesture: SocialGesture | null = null;', `  private boxYarn?: YarnToy3D;
  public boxStopSocial(): void { this.boxSocialGesture = null; this.boxYarn?.clear(); }
  public boxSocialGesture: SocialGesture | null = null;`);
    replace('this.tmpFxPos.set(-0.52, 0.44, 0.18)', 'this.tmpFxPos.set(-0.52, 0.86, 0.18)');
    replace('this.angerSprite.scale.setScalar(0.30 * pulse', 'this.angerSprite.scale.setScalar(0.46 * pulse');
    replace('    const updatePaw = (paw: PawTrack3D, isLeft: boolean) => {', `    const yarn = yarnPlayPose(this.boxSocialGesture, t);
    if (yarn && !this.boxYarn) this.boxYarn = new YarnToy3D(this.scene);
    this.boxYarn?.update(yarn, this.catRoot.position);
    const updatePaw = (paw: PawTrack3D, isLeft: boolean) => {
      if (yarn) {
        const active = paw.side === yarn.side;
        this.tmpV1.set(active ? yarn.x - paw.side * .13 : paw.side * .36,
          active ? yarn.y + .08 + yarn.lift : .42, active ? yarn.z - .09 : .63).add(this.catRoot.position);
        paw.tuckWeight = 0;
        paw.pos.copy(paw.spring.step(this.tmpV1, dt)); paw.last.copy(paw.pos); return;
      }
      const social = socialPawPose(this.boxSocialGesture, t, paw.side);
      if (social) {
        this.tmpV1.set(paw.side * (0.28 + .2 * social.lift + .14 * social.swing + .3 * social.reach),
          -.14 + .68 * social.lift, .58 + .2 * social.reach).applyMatrix4(this.headMount.matrixWorld);
        paw.pos.copy(paw.spring.step(this.tmpV1, dt)); paw.last.copy(paw.pos); return;
      }`);
    replace('      this.popups.length > 0 ||', "      !!yarnPlayPose(this.boxSocialGesture, this.elapsed) || !!socialPawPose(this.boxSocialGesture, this.elapsed, this.boxSocialGesture?.side ?? 1) || this.popups.length > 0 ||");
  } else {
    replace('headPt.y - 34);', 'headPt.y - 104);');
    replace('const sc = this.crossAmount * slamPulse;', 'const sc = this.crossAmount * slamPulse * 1.5;');
    replace('    // Unconditionally stable, framerate-independent tracking', `    const social = socialPawPose(this.boxSocialGesture, this.elapsed, sideSign);
    if (social) {
      paw.mode = 'groom'; paw.idleWeight = paw.curlWeight = 0;
      const head = this.spinePoint(.24, 0);
      paw.target = { x: head.x + sideSign * (26 + 22 * social.lift + 12 * social.swing + 30 * social.reach),
        y: head.y + 35 - 66 * social.lift };
    }
    // Unconditionally stable, framerate-independent tracking`);
  }
  fs.writeFileSync(target, source);
}
