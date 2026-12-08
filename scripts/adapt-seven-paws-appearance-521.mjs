import fs from 'node:fs';
import path from 'node:path';

const vendor = process.argv[2];
const src = path.join(vendor, 'src');
const additions = path.join(vendor, '../kurocat-5.2.1/src');

function adapt(file, edits) {
  const target = path.join(src, file);
  let source = fs.readFileSync(target, 'utf8').replaceAll('\r\n', '\n');
  for (const [before, after] of edits) {
    if (source.split(before).length !== 2) throw new Error('KuroCat 5.2.1 adaptation anchor: ' + file + ' ' + before);
    source = source.replace(before, after);
  }
  fs.writeFileSync(target, source);
}

for (const file of ['naiwaDeskGlbDev.ts', 'glbCharacter3d.ts', 'customCharacterTypes.ts'])
  fs.copyFileSync(path.join(additions, file), path.join(src, file));
fs.cpSync(path.join(additions, 'assets/naiwa'), path.join(src, 'assets/naiwa'), { recursive: true });

adapt('cat2dMath.ts', [
  ['cx: sp.x + purrShift + spotX * 65 * scaleX,', 'cx: sp.x + purrShift + spotX * 65 * scaleX + overflowY * shearX,'],
]);
adapt('catNameTag3d.ts', [
  ['    bodyChubbiness: number;\n', ''],
  ['(params.collarRadiusAtY / Math.max(0.05, this.collarR)) * params.bodyChubbiness', 'params.collarRadiusAtY / Math.max(0.05, this.collarR)'],
]);
adapt('catSkins.ts', [
  ['  eyeCatchlight?: boolean;', "  eyeCatchlight?: boolean;\n  eyeCatchlightStyle?: 'none' | 'single' | 'double' | 'star';\n  tailStyle?: 'classic' | 'plume';"],
  ['  eyeCatchlight: boolean;', "  eyeCatchlight: boolean;\n  eyeCatchlightStyle?: CatSkinConfig['eyeCatchlightStyle'];\n  tailStyle?: CatSkinConfig['tailStyle'];"],
  ['    eyeCatchlight: raw.eyeCatchlight ?? !darkBase,', '    eyeCatchlight: raw.eyeCatchlight ?? !darkBase,\n    eyeCatchlightStyle: raw.eyeCatchlightStyle,\n    tailStyle: raw.tailStyle,'],
]);
adapt('catEngine.ts', [
  ['const tailW = s.tailFluffy ? 20.0 : 16.0;', "const tailW = s.tailStyle === 'plume' ? 29 : s.tailFluffy ? 20 : 16;"],
  ['          if (s.eyeCatchlight || sparkleBoost > 0.25) {', "          const style = s.eyeCatchlightStyle;\n          const showCatchlight = style ? style !== 'none' : s.eyeCatchlight;\n          if (showCatchlight || (!style && sparkleBoost > 0.25)) {"],
  ['            const ca = s.eyeCatchlight ? 0.94', '            const ca = showCatchlight ? 0.94'],
  ['            ctx.arc(\n              px - (3.6 + sparkleBoost * 0.8) * eScale,', "            if (style !== 'star') ctx.arc(\n              px - (3.6 + sparkleBoost * 0.8) * eScale,"],
  [
    '            ctx.arc(px + 3.2 * eScale, py + 3.2 * eScale, (1.2 + sparkleBoost * 0.4) * Math.max(0.7, eScale), 0, Math.PI * 2);\n            ctx.fill();',
    [
      "            if (style === 'star') {",
      '              const cx = px - 3.6 * eScale, cy = py - 4 * eScale;',
      '              for (let i = 0; i < 8; i++) {',
      '                const angle = i * Math.PI / 4;',
      '                const radius = (i % 2 === 0 ? 5.5 : 1.5) * eScale;',
      '                ctx.lineTo(cx + radius * Math.cos(angle), cy + radius * Math.sin(angle));',
      '              }',
      '              ctx.closePath();',
      '              ctx.fill();',
      "            } else if (style !== 'single') {",
      '              ctx.arc(px + 3.2 * eScale, py + 3.2 * eScale, (1.2 + sparkleBoost * 0.4) * Math.max(0.7, eScale), 0, Math.PI * 2);',
      '              ctx.fill();',
      '            }',
    ].join('\n'),
  ],
]);
adapt('naiwaDeskGlbDev.ts', [
  ["  getPawKeyIds: () => { left: string | null; right: string | null };", "  getPawKeyIds: () => { left: string | null; right: string | null };\n  mouseOnLeft?: () => boolean;"],
  ["    const mousing =\n      isLeftViewer &&", "    const mousing =\n      isLeftViewer === (this.host.mouseOnLeft?.() ?? true) &&"],
  ["      (this.palmStanceActive || (!privacyActive && mode === 'mouse') || (!this.bothHandsOnKeys && mode !== 'key'));", "      mode !== 'gamepad' &&\n      (this.palmStanceActive || (!privacyActive && mode === 'mouse') || (!this.bothHandsOnKeys && mode !== 'key'));"],
]);

adapt('audio.ts', [
  ['  public setMuted(muted: boolean): void {', '  public getExternalSfxVolume(): number {\n    return this.enabled && !this.isEffectivelyMuted() ? this.masterVolume : 0;\n  }\n\n  public setMuted(muted: boolean): void {'],
]);
adapt('keyboard3d.ts', [
  ['  private readonly mouseShape = new THREE.Group();', [
    '  private readonly mouseShape = new THREE.Group();',
    '  private boxCritterMouse?: THREE.Group;',
    '  public boxSetMouseStyle(critter: boolean): void {',
    '    if (critter && !this.boxCritterMouse) {',
    '      const group = new THREE.Group();',
    "      group.name = 'critter-mouse';",
    '      const add = (color: string, scale: [number, number, number], pos: [number, number, number]) => {',
    '        const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12), new THREE.MeshBasicMaterial({ color }));',
    '        mesh.scale.set(...scale);',
    '        mesh.position.set(...pos);',
    '        group.add(mesh);',
    '      };',
    "      add('#838a9b', [0.168, 0.05, 0.236], [0, 0.04, 0]);",
    "      add('#cfd3dd', [0.162, 0.079, 0.226], [0, 0.052, 0]);",
    '      for (const side of [-1, 1]) {',
    "        add('#8b92a3', [0.062, 0.056, 0.024], [side * 0.142, 0.098, 0]);",
    "        add('#f5c5d1', [0.041, 0.036, 0.015], [side * 0.142, 0.101, 0.018]);",
    '      }',
    "      add('#eb8da4', [0.023, 0.015, 0.017], [0, 0.057, 0.221]);",
    "      add('#787e8d', [0.016, 0.014, 0.036], [0, 0.126, 0.070]);",
    '      const tail = new THREE.CatmullRomCurve3([',
    '        new THREE.Vector3(0, 0.025, -0.19), new THREE.Vector3(-0.08, 0.019, -0.24),',
    '        new THREE.Vector3(-0.19, 0.016, -0.20), new THREE.Vector3(-0.22, 0.014, -0.13),',
    '      ]);',
    "      group.add(new THREE.Mesh(new THREE.TubeGeometry(tail, 16, 0.010, 6, false), new THREE.MeshBasicMaterial({ color: '#e8aebc' })));",
    '      this.mouseGroup.add(group);',
    '      this.boxCritterMouse = group;',
    '    }',
    '    if (this.boxCritterMouse) {',
    '      this.boxCritterMouse.userData.selected = critter;',
    '      this.boxCritterMouse.visible = critter && !this.pad.enabled;',
    '    }',
    '    this.mouseShape.visible = !critter && !this.pad.enabled;',
    '  }',
  ].join('\n')],
  ['    this.mouseShape.visible = !enabled;', '    const critter = this.boxCritterMouse?.userData.selected === true;\n    if (this.boxCritterMouse) this.boxCritterMouse.visible = !enabled && critter;\n    this.mouseShape.visible = !enabled && !critter;'],
  ['    this.mouseShape.updateMatrixWorld(false);\n    return out.set(0, 0.115, -0.05).applyMatrix4(this.mouseShape.matrixWorld);', '    const shape = this.boxCritterMouse?.visible ? this.boxCritterMouse : this.mouseShape;\n    shape.updateMatrixWorld(false);\n    return out.set(0, 0.115, -0.05).applyMatrix4(shape.matrixWorld);'],
  ['    this.mouseShape.scale.set(1 + 0.03 * anyPress, 1 - 0.10 * anyPress, 1);', '    this.mouseShape.scale.set(1 + 0.03 * anyPress, 1 - 0.10 * anyPress, 1);\n    if (this.boxCritterMouse?.visible) this.boxCritterMouse.scale.copy(this.mouseShape.scale);'],
]);

adapt('catEngine3d.ts', [
  ["import * as THREE from 'three';", "import * as THREE from 'three';\nimport type { NaiwaDeskGlbDevOverlay } from './naiwaDeskGlbDev';\nimport type { Character3DFrameState } from './customCharacterTypes';"],
  ['      bodyChubbiness: this.currentContour.bodyChubbiness,\n', ''],
  ['      uShineAmt: { value: 0 },', '      uShineAmt: { value: 0 },\n      uBoxCatchlightStyle: { value: 0 },'],
  ['      uniform float uShineAmt;', '      uniform float uShineAmt;\n      uniform float uBoxCatchlightStyle;'],
  ['          float hi = clamp(max(h1, max(h2, h3))', '          if (uBoxCatchlightStyle > 0.5) {\n            h2 = 0.0;\n            h3 = 0.0;\n            if (uBoxCatchlightStyle > 1.5) {\n              vec2 diamond = abs(d1);\n              float star = min(diamond.x * 3.0 + diamond.y, diamond.x + diamond.y * 3.0);\n              h1 = 1.0 - smoothstep(0.27, 0.31, star);\n            }\n          }\n          float hi = clamp(max(h1, max(h2, h3))'],
  ['    const shineAmt = pal?.eyeCatchlight ? 1.0 + sparkleBoost * 0.20 : Math.min(1.16, sparkleBoost * 1.25);', "    const catchStyle = this.currentSkin?.eyeCatchlightStyle;\n    const shineAmt = catchStyle === 'none' ? 0 : (catchStyle || pal?.eyeCatchlight) ? 1.0 + sparkleBoost * 0.20 : Math.min(1.16, sparkleBoost * 1.25);"],
  ['        e.mat.uniforms.uShineAmt.value = shineAmt;', "        e.mat.uniforms.uShineAmt.value = shineAmt;\n        e.mat.uniforms.uBoxCatchlightStyle.value = catchStyle === 'star' ? 2 : catchStyle === 'single' ? 1 : 0;"],
  ['(u) => mix(0.068, 0.044, u) * fluffyMul * (1 - 0.12 * Math.sin(u * Math.PI)),', "(u) => this.currentSkin?.tailStyle === 'plume'\n          ? mix(0.080, 0.156, smoothstep(0, 0.62, u)) * (1 - 0.24 * smoothstep(0.66, 1, u))\n          : mix(0.068, 0.044, u) * fluffyMul * (1 - 0.12 * Math.sin(u * Math.PI)),"],
  ['  private disposed = false;', [
    '  private disposed = false;',
    '  private boxNaiwa?: NaiwaDeskGlbDevOverlay;',
    '  private boxNaiwaRequested = false;',
    '  private boxNaiwaBlink = 0;',
    '  public boxSetMouseStyle(critter: boolean): void { this.desk.boxSetMouseStyle(critter); }',
    '  public boxSetNaiwa(enabled: boolean): void {',
    '    if (this.boxNaiwaRequested === enabled) return;',
    '    this.boxNaiwaRequested = enabled;',
    '    if (!enabled) {',
    '      if (this.boxNaiwa) {',
    '        this.boxNaiwa.setVisible(false);',
    '        this.boxNaiwa.group.removeFromParent();',
    '        this.boxNaiwa.dispose();',
    '        this.boxNaiwa = undefined;',
    '        this.setSeatedCatVisible(true);',
    '        this.boxApplyDesktopLayout();',
    '      }',
    '      return;',
    '    }',
    "    void import('./naiwaDeskGlbDev').then(({ NaiwaDeskGlbDevOverlay }) => {",
    '      if (this.disposed || !this.boxNaiwaRequested || this.boxNaiwa) return;',
    '      this.boxNaiwa = new NaiwaDeskGlbDevOverlay({',
    '        desk: this.desk,',
    '        mouseOnLeft: () => this.boxLeftMouse,',
    '        getPawKeyIds: () => ({ left: this.paws.L.keyId, right: this.paws.R.keyId }),',
    '        onLoaded: () => this.wakeRendering(),',
    '      });',
    '      this.scene.add(this.boxNaiwa.group);',
    '      this.boxNaiwa.preload();',
    "    }).catch(error => console.warn('Naiwa model could not load', error));",
    '  }',
  ].join('\n')],
  ['  public dispose(): void {', '  public dispose(): void {\n    this.boxSetNaiwa(false);'],
  ['    const dozeClose = this.dozeLidClose;', '    this.boxNaiwaBlink = blinkClose;\n    const dozeClose = this.dozeLidClose;'],
  ['    this.externalRenderHook?.(dt);', [
    '    this.externalRenderHook?.(dt);',
    '    const naiwa = this.boxNaiwa;',
    '    if (naiwa?.isReady()) {',
    '      this.setSeatedCatVisible(false);',
    '      if (!naiwa.group.visible) naiwa.setVisible(true);',
    '      const left = this.paws.L, right = this.paws.R;',
    '      const leftMouse = this.isMousing() && this.boxLeftMouse;',
    '      const rightMouse = this.isMousing() && !this.boxLeftMouse;',
    '      const gesture = this.boxSocialGesture;',
    '      const gestureLeft = !!socialPawPose(gesture, this.elapsed, -1) || !!yarnPlayPose(gesture, this.elapsed);',
    '      const gestureRight = !!socialPawPose(gesture, this.elapsed, 1) || !!yarnPlayPose(gesture, this.elapsed);',
    '      const state: Pick<Character3DFrameState, "dt" | "elapsed" | "rootPos" | "rootRot" | "rootScale" | "leftPawWorld" | "rightPawWorld" | "leftPawDown" | "rightPawDown" | "leftPawMode" | "rightPawMode" | "lookX" | "lookY" | "blinkAmt" | "sleepAmt" | "privacyAmt" | "peekAmt" | "peekEdge" | "mouseLeftDown" | "mouseRightDown" | "knitAmt" | "knitPhase" | "knitGlanceAmt"> = {',
    '        dt, elapsed: this.elapsed, rootPos: this.catRoot.position, rootRot: this.catRoot.rotation, rootScale: this.catRoot.scale.x,',
    '        leftPawWorld: left.pos, rightPawWorld: right.pos, leftPawDown: left.down, rightPawDown: right.down,',
    "        leftPawMode: this.privacyMode ? 'privacy' : gestureLeft ? 'gamepad' : leftMouse ? 'mouse' : left.keyId && (left.down || this.elapsed - left.t0 < 0.52) ? 'key' : 'rest',",
    "        rightPawMode: this.privacyMode ? 'privacy' : gestureRight ? 'gamepad' : rightMouse ? 'mouse' : right.keyId && (right.down || this.elapsed - right.t0 < 0.52) ? 'key' : 'rest',",
    '        lookX: this.sGazeX.x, lookY: this.sGazeY.x, blinkAmt: this.boxNaiwaBlink, sleepAmt: this.sleepAmt, privacyAmt: this.privacyClose,',
    '        peekAmt: this.peekAmt, peekEdge: this.peekEdge, mouseLeftDown: this.leftMouseDown, mouseRightDown: this.rightMouseDown,',
    '        knitAmt: 0, knitPhase: 0, knitGlanceAmt: 0,',
    '      };',
    '      naiwa.update(state as Character3DFrameState);',
    '    }',
  ].join('\n')],
  ['  public applyRemoteTap(zone: PetTapZone): void {\n    if (!zone || this.privacyMode || this.treatActive || this.externalRenderHook) return;', '  public applyRemoteTap(zone: PetTapZone): void {\n    if (!zone || this.privacyMode || this.treatActive || this.externalRenderHook) return;\n    if (this.boxNaiwa?.isReady()) {\n      this.boxNaiwa.onTapZone(zone);\n      this.wakeRendering();\n      return;\n    }'],
]);
