import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendor = path.join(root, 'modules/SevenPaws/vendor/kurocat/src');
function adapt(file, edit) {
  const target = path.join(vendor, file);
  let source = fs.readFileSync(target, 'utf8').replaceAll('\r\n', '\n');
  const replace = (before, after) => {
    if (!source.includes(before)) throw new Error(`Keyboard adapter no longer matches ${file}: ${before.slice(0, 100)}`);
    source = source.replace(before, after);
  };
  edit(replace);
  fs.writeFileSync(target, source);
}

adapt('catEngine3d.ts', replace => {
  replace("import * as THREE from 'three';", `import * as THREE from 'three';
import { KeyStrikeFeedback, keyboardRecoil, pawRebound, HIT_STOP } from '../../../src/pet/keyStrikeFeedback';
import { KeyLanding3D } from '../../../src/pet/keyLanding3d';`);
  replace('  private readonly popups: Popup3D[] = [];', `  private readonly popups: Popup3D[] = [];
  private readonly boxStrikes = new KeyStrikeFeedback();
  private boxLanding!: KeyLanding3D;
  private readonly boxReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  public boxClearKeyboard(): void {
    this.boxStrikes.clear(); this.boxLanding?.clear(); this.desk.releaseAllKeys();
    this.paws.L.down = this.paws.R.down = false;
    this.paws.L.keyId = this.paws.R.keyId = null;
    for (const popup of this.popups) { this.scene.remove(popup.sprite); popup.sprite.material.dispose(); }
    this.popups.length = 0;
  }
  private boxUpdateKeyboard(t: number): void {
    if (this.privacyMode || this.peekAmt > 0.35) { this.boxClearKeyboard(); return; }
    this.boxStrikes.update(t, strike => {
      this.desk.setKeyDown(strike.id, true);
      this.boxLanding.land(this.desk.keyTopWorld(strike.id, new THREE.Vector3()), t);
      this.sSquash.kick(0.65); this.sPitch.kick(0.95);
      if (this.showKeyBubbles) this.spawnKeyPopup(strike.id, strike.label, strike.side);
    }, id => this.desk.setKeyDown(id, false));
  }`);
  replace('this.desk = new KeyboardAndMouse3D(this.scene);', 'this.desk = new KeyboardAndMouse3D(this.scene); this.boxLanding = new KeyLanding3D(this.scene);');
  replace('    this.desk.dispose();', '    this.boxLanding.dispose(); this.desk.dispose();');
  replace('    this.desk.setKeyDown(k.spec.id, true);', '    this.boxStrikes.press(k.spec.id, bubble, paw.side, this.elapsed + paw.dur);');
  replace(`    if (this.showKeyBubbles) {
      this.spawnKeyPopup(k.spec.id, bubble, paw.side);
    }`, '    // Labels and landing effects begin when the paw reaches the key.');
  replace('    this.desk.setKeyDown(k.spec.id, false);', '    this.boxStrikes.release(k.spec.id);');
  replace(`    this.desk.setKeyDown(keyId, true);
    this.sSquash.kick(0.24);
    if (this.showKeyBubbles) {
      this.spawnKeyPopup(keyId, bubbleLabel, 1);
    }
    window.setTimeout(() => {
      if (!this.tailTap.down) this.desk.setKeyDown(keyId, false);
    }, 170);`, `    this.boxStrikes.press(keyId, bubbleLabel, 1, this.elapsed + this.tailTap.dur);
    this.sSquash.kick(0.24);`);
  replace('    this.desk.update(dt, this.leftMouseDown, this.rightMouseDown, deskHopY, this.privacyClose, mousing);', `    this.boxUpdateKeyboard(t);
    this.desk.update(dt, this.leftMouseDown, this.rightMouseDown, deskHopY, this.privacyClose, mousing);`);
  replace('this.desk.deskGroup.position.y = -peek * 1.65;', 'this.desk.deskGroup.position.y = -peek * 1.65 + keyboardRecoil(t - this.boxStrikes.lastLanding, this.boxReducedMotion.matches);');
  replace(`        if (paw.down) {
          const u = clamp((t - paw.t0) / paw.dur, 0, 1);`, `        const landingAge = t - paw.t0 - paw.dur;
        if (paw.down || landingAge < HIT_STOP) {
          const u = clamp((t - paw.t0) / paw.dur, 0, 1);`);
  replace('          paw.pos.y += Math.sin(u * Math.PI) * 0.22;', '          paw.pos.y += Math.sin(u * Math.PI) * 0.22 + pawRebound(landingAge, this.boxReducedMotion.matches);');
  replace('const hover = this.tmpV2.set(kt.x, kt.y + 0.14, kt.z - 0.05);', 'const hover = this.tmpV2.set(kt.x, kt.y + 0.14 + pawRebound(landingAge, this.boxReducedMotion.matches), kt.z - 0.05);');
  replace('  private updateTransientFx(dt: number, t: number): void {', `  private updateTransientFx(dt: number, t: number): void {
    this.boxLanding.update(t, this.boxReducedMotion.matches);`);
  // Keep the 780ms rise independent of key-up; a short physical tap must remain visible.
  replace('if (age > 1.2 || tailAge > 0.55)', 'if (age > 0.780 || !this.showKeyBubbles || this.privacyMode)');
  replace('const fade = p.upAt !== null ? 1 - smoothstep(0.18, 0.55, tailAge) : 1;', 'const fade = 0.65 * (1 - smoothstep(0.390, 0.780, age));');
  replace('p.sprite.position.y += dt * 0.20;', 'p.sprite.position.y += this.boxReducedMotion.matches ? 0 : dt * 1.1;');
  replace('if (this.popups.length > 5)', 'if (this.popups.length > 24)');
  replace('      this.popups.length > 0 ||', '      this.popups.length > 0 || this.boxStrikes.strikes.length > 0 || this.elapsed - this.boxStrikes.lastLanding < 0.55 ||');
});

adapt('keyboard3d.ts', replace => {
  replace('Math.min(0.032, this.capH * 0.7)', 'Math.min(0.055, this.capH * 0.9)');
  replace('const kUpDepth = approach(24, dt);', 'const kUpDepth = approach(36, dt);');
});

adapt('catEngine.ts', replace => {
  replace('if (this.bubbles.length >= 6)', 'if (this.bubbles.length >= 24)');
  replace('const baseX = Math.max(minX, Math.min(maxX, keyX * 0.45 + this.kbCenterX * 0.55));', 'const baseX = Math.max(20, Math.min(this.logicalW - 20, keyX));');
  replace('      y: 292,\n      targetY: staggerY,', '      y: this.kbCenterY - 15,\n      targetY: this.kbCenterY - 15,');
  replace('      lifetime: 940,', '      lifetime: 780,');
  replace('  private layoutBubbles(): void {', '  private layoutBubbles(): void { return;');
  replace('const desiredY = b.targetY - age * 10;', "const desiredY = b.targetY - (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 70 * (1 - (1 - age) ** 1.6));");
  replace('  public onKeyDown(vk:', `  public boxClearKeyboard(): void {
    this.bubbles.length = 0;
    for (const vk of [...this.heldKeys.keys()]) this.onKeyUp(vk);
    for (const anim of this.keyAnims.values()) { anim.pressed = false; anim.pressAmount = 0; }
  }
  public onKeyDown(vk:`);
});
