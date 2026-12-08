import fs from 'node:fs';
import path from 'node:path';

// Keep the official left-side pose and adapt the mouse-facing arm to Box's selected side.
const src = path.join(process.argv[2], 'src');
function adapt(file, edit) {
  const target = path.join(src, file);
  let code = fs.readFileSync(target, 'utf8').replaceAll('\r\n', '\n');
  const replace = (before, after) => {
    if (!code.includes(before)) throw new Error(`Plaza 5.2.2 anchor missing in ${file}: ${before}`);
    code = code.replaceAll(before, after);
  };
  edit(replace);
  fs.writeFileSync(target, code);
}

adapt('plazaSprite2dRenderer.ts', replace => {
  replace('  mouseActive?: boolean;', '  mouseActive?: boolean;\n  mouseOnLeft?: boolean;');
  replace('    return this.spec !== null;', "    return this.spec !== null && this.images.has('base');");
  replace("v?.dataUrl ? v.dataUrl.length : v?.url || ''", "v?.dataUrl || v?.url || ''");
  replace('const effectiveLeftTap = mouseWanted ? 0 : state.leftTapTarget;', `const mouseOnLeft = state.mouseOnLeft !== false;
    const effectiveLeftTap = mouseWanted && mouseOnLeft ? 0 : state.leftTapTarget;
    const effectiveRightTap = mouseWanted && !mouseOnLeft ? 0 : state.rightTapTarget;`);
  replace('(state.rightTapTarget - this.rightTap) * (state.rightTapTarget > this.rightTap ? riseRate : fallRate);',
    '(effectiveRightTap - this.rightTap) * (effectiveRightTap > this.rightTap ? riseRate : fallRate);');
  replace('const restPawX = state.catCenterX - boxSize * 0.22;', `const side = mouseOnLeft ? -1 : 1;
    const restPawX = state.catCenterX + side * boxSize * 0.22;`);
  replace('? clampNum(state.mouseTarget.x - restPawX, -boxSize * 0.56, boxSize * 0.14)\n      : -boxSize * 0.36;',
    '? -side * clampNum(-side * (state.mouseTarget.x - restPawX), -boxSize * 0.56, boxSize * 0.14)\n      : side * boxSize * 0.36;');
  replace('this.mouseBlend * 0.055', 'this.mouseBlend * -side * 0.055');
  replace("const lpRef = this.spec.layers.leftPaw;\n    if (mb > 0.25", "const mouseOnLeft = state.mouseOnLeft !== false;\n    const lpRef = this.spec.layers.leftPaw;\n    if (mouseOnLeft && mb > 0.25");
  replace('    } else if (mb > 0.01) {', '    } else if (mouseOnLeft && mb > 0.01) {');
  replace("    if (this.rightTap > 0.35 && this.images.has('rightPawDown')) {", `    if (!mouseOnLeft && mb > 0.25 && this.images.has('leftPawMouse')) {
      const ref = this.spec.layers.leftPawMouse;
      const restDeg = ref?.restDeg ?? 0;
      const tapDeg = ref?.tapDeg ?? restDeg - 5;
      ctx.save();
      ctx.scale(-1, 1);
      this.drawLayer(ctx, 'leftPawMouse', tf.boxSize, restDeg + (tapDeg - restDeg) * this.mousePress,
        -tf.mouseMoveDx * 0.72 + extraReachX, tf.mouseMoveDy * 0.72 + extraReachY + clickDrop);
      ctx.restore();
    } else if (!mouseOnLeft && mb > 0.01) {
      const restDeg = rpRef?.restDeg ?? 0;
      const keyDeg = restDeg + ((rpRef?.tapDeg ?? 16) - restDeg) * this.rightTap;
      const mouseDeg = restDeg - clampNum(mouseCfg?.tiltDeg ?? 14, -45, 45) + this.mousePress * 5;
      this.drawLayer(ctx, 'rightPaw', tf.boxSize, keyDeg * (1 - mb) + mouseDeg * mb,
        state.rightOffsetX * (1 - mb) + (tf.mouseDxTotal * (1 - tf.bodyShiftRatio) - extraReachX) * mb,
        this.rightTap * strikeDrop * (1 - mb) + (tf.mouseDyTotal * 0.85 + extraReachY + clickDrop) * mb);
    } else if (this.rightTap > 0.35 && this.images.has('rightPawDown')) {`);
});

adapt('customCharacterTypes.ts', replace => {
  replace('  mouseActive: boolean;', '  mouseActive: boolean;\n  mouseOnLeft?: boolean;');
});

adapt('plazaCharacter3d.ts', replace => {
  replace("    const isMousing =\n      (state.leftPawMode === 'mouse' || state.mouseActive) &&", `    const mouseOnLeft = state.mouseOnLeft !== false;
    const side = mouseOnLeft ? -1 : 1;
    const mouseWorld = mouseOnLeft ? state.leftPawWorld : state.rightPawWorld;
    const isMousing =
      ((mouseOnLeft ? state.leftPawMode : state.rightPawMode) === 'mouse' || state.mouseActive) &&`);
  replace("      !isMousing &&\n      (state.leftPawDown", "      (!isMousing || !mouseOnLeft) &&\n      (state.leftPawDown");
  replace("      state.rightPawDown || state.rightPawMode === 'key' || now < this.rightKickUntil;", "      (!isMousing || mouseOnLeft) &&\n      (state.rightPawDown || state.rightPawMode === 'key' || now < this.rightKickUntil);");
  replace('    let leftTipSumX = 0;', `    let rightTipSumX = 0;
    let rightTipMinY = Infinity;
    let rightTipMaxZ = -Infinity;
    let rightArmCount = 0;
    let leftTipSumX = 0;`);
  replace('  private readonly leftRestTip =', '  private readonly rightRestTip = new THREE.Vector3(0.45, 0.38, 0.34);\n  private readonly leftRestTip =');
  replace('        leftArmCount += 1;\n      }', `        leftArmCount += 1;
      } else if (mountKey === 'rightArm') {
        rightTipSumX += px;
        rightTipMinY = Math.min(rightTipMinY, py - sy * 0.45);
        rightTipMaxZ = Math.max(rightTipMaxZ, pz + sz * 0.45);
        rightArmCount += 1;
      }`);
  replace('    if (leftArmCount > 0) {', `    if (rightArmCount > 0) {
      this.rightRestTip.set(
        clampNum(rightTipSumX / rightArmCount, 0.18, 0.85),
        clampNum(rightTipMinY, 0.14, 0.72),
        clampNum(rightTipMaxZ, 0.14, 0.65),
      );
    }
    if (leftArmCount > 0) {`);
  replace('this.tmpLocal.copy(state.leftPawWorld).sub(state.rootPos).multiplyScalar(invScale);\n      this.tmpLocal.x = clampNum(this.tmpLocal.x, -1.65, -0.55);',
    'this.tmpLocal.copy(mouseWorld).sub(state.rootPos).multiplyScalar(invScale);\n      this.tmpLocal.x = -side * clampNum(-side * this.tmpLocal.x, -1.65, -0.55);');
  replace('    const dxTotal = clampNum(this.mouseTargetLocal.x - this.leftRestTip.x, -0.98, 0.1);\n    const dyTotal = clampNum(this.mouseTargetLocal.y - this.leftRestTip.y, -0.36, 0.14);\n    const dzTotal = clampNum(this.mouseTargetLocal.z - this.leftRestTip.z, -0.05, 0.56);', `    const restTip = mouseOnLeft ? this.leftRestTip : this.rightRestTip;
    const dxTotal = -side * clampNum(-side * (this.mouseTargetLocal.x - restTip.x), -0.98, 0.1);
    const dyTotal = clampNum(this.mouseTargetLocal.y - restTip.y, -0.36, 0.14);
    const dzTotal = clampNum(this.mouseTargetLocal.z - restTip.z, -0.05, 0.56);`);
  replace('      -0.14 * mb,', '      side * 0.14 * mb,');
  replace('        mb * 0.065 +', '        -side * mb * 0.065 +');
  replace('const mouseArmDx = clampNum(dxTotal * 0.58, -0.56, 0.14);',
    'const mouseArmDx = -side * clampNum(-side * dxTotal * 0.58, -0.56, 0.14);');
  replace('    leftArm.position.set(\n      MOUNT_PIVOTS.leftArm[0] + keyArmDx * (1 - mb) + mouseArmDx * mb,\n      MOUNT_PIVOTS.leftArm[1] + keyArmDy * (1 - mb) + mouseArmDy * mb,\n      MOUNT_PIVOTS.leftArm[2] + keyArmDz * (1 - mb) + mouseArmDz * mb,\n    );\n    leftArm.rotation.set(\n      (0.08 + this.leftTap * 0.52) * (1 - mb) + (0.34 + this.mousePress * 0.22) * mb,\n      -0.22 * mb,\n      (-0.05 - this.leftTap * 0.12) * (1 - mb) + (-0.30 - this.mousePress * 0.08) * mb,\n    );', `    const leftBlend = mouseOnLeft ? mb : 0;
    const rightBlend = mouseOnLeft ? 0 : mb;
    leftArm.position.set(
      MOUNT_PIVOTS.leftArm[0] + keyArmDx * (1 - leftBlend) + mouseArmDx * leftBlend,
      MOUNT_PIVOTS.leftArm[1] + keyArmDy * (1 - leftBlend) + mouseArmDy * leftBlend,
      MOUNT_PIVOTS.leftArm[2] + keyArmDz * (1 - leftBlend) + mouseArmDz * leftBlend,
    );
    leftArm.rotation.set(
      (0.08 + this.leftTap * 0.52) * (1 - leftBlend) + (0.34 + this.mousePress * 0.22) * leftBlend,
      -0.22 * leftBlend,
      (-0.05 - this.leftTap * 0.12) * (1 - leftBlend) + (-0.30 - this.mousePress * 0.08) * leftBlend,
    );`);
  replace('MOUNT_PIVOTS.rightArm[0] + this.rightKeyX * (1 - rightThink) - 0.14 * rightThink,',
    'MOUNT_PIVOTS.rightArm[0] + (this.rightKeyX * (1 - rightThink) - 0.14 * rightThink) * (1 - rightBlend) + mouseArmDx * rightBlend,');
  replace('MOUNT_PIVOTS.rightArm[1] - this.rightTap * 0.15 * (1 - rightThink) + (0.16 + thinkBob) * rightThink,',
    'MOUNT_PIVOTS.rightArm[1] + (-this.rightTap * 0.15 * (1 - rightThink) + (0.16 + thinkBob) * rightThink) * (1 - rightBlend) + mouseArmDy * rightBlend,');
  replace('MOUNT_PIVOTS.rightArm[2] + this.rightTap * 0.14 * (1 - rightThink) + 0.22 * rightThink,',
    'MOUNT_PIVOTS.rightArm[2] + (this.rightTap * 0.14 * (1 - rightThink) + 0.22 * rightThink) * (1 - rightBlend) + mouseArmDz * rightBlend,');
  replace('(0.08 + this.rightTap * 0.52) * (1 - rightThink) - 0.68 * rightThink,\n      -0.24 * rightThink,\n      (0.05 + this.rightTap * 0.12) * (1 - rightThink) - 0.28 * rightThink,',
    '((0.08 + this.rightTap * 0.52) * (1 - rightThink) - 0.68 * rightThink) * (1 - rightBlend) + (0.34 + this.mousePress * 0.22) * rightBlend,\n      -0.24 * rightThink + 0.22 * rightBlend,\n      ((0.05 + this.rightTap * 0.12) * (1 - rightThink) - 0.28 * rightThink) * (1 - rightBlend) + (0.30 + this.mousePress * 0.08) * rightBlend,');
  replace('    let bodyShiftX = -0.26 * mb;', '    let bodyShiftX = side * 0.26 * mb;');
  replace('this.tmpLocal.copy(state.leftPawWorld).sub(state.rootPos).multiplyScalar(invScale);\n      bodyShiftX = clampNum((this.tmpLocal.x + 0.42) * 0.34, -0.38, 0) * mb;',
    'this.tmpLocal.copy(mouseWorld).sub(state.rootPos).multiplyScalar(invScale);\n      bodyShiftX = side * clampNum((side * this.tmpLocal.x - 0.42) * 0.34, 0, 0.38) * mb;');
  replace('        mb * 0.13 +', '        -side * mb * 0.13 +');
  replace('        mb * 0.07 +', '        -side * mb * 0.07 +');
  replace('    const wantLeftIk = (isMousing || leftKeyActive)', '    const wantLeftIk = ((isMousing && mouseOnLeft) || leftKeyActive)');
  replace('      const wantRightThink = !rightKeyActive && ta > 0.08 && Boolean(rightArm);', `      const rightGrip = isMousing && !mouseOnLeft;
      const wantRightThink = !rightGrip && !rightKeyActive && ta > 0.08 && Boolean(rightArm);`);
  replace('(rightKeyActive || wantRightThink) && Boolean(rightArm)', '(rightGrip || rightKeyActive || wantRightThink) && Boolean(rightArm)');
  replace('const targetRightWeight = rightKeyActive ? 1', 'const targetRightWeight = rightGrip || rightKeyActive ? 1');
  replace('approach(rightKeyActive ? 20 : 10, dt)', 'approach(rightGrip || rightKeyActive ? 20 : 10, dt)');
  replace('          if (isMousing) {\n            this.tmpTargetW.y', '          if (isMousing && mouseOnLeft) {\n            this.tmpTargetW.y');
  replace('          if (rightKeyActive) {\n            this.tmpTargetW.copy(state.rightPawWorld);', `          if (rightGrip) {
            this.tmpTargetW.copy(state.rightPawWorld);
            this.tmpTargetW.y += 0.02 - this.mousePress * 0.045;
          } else if (rightKeyActive) {
            this.tmpTargetW.copy(state.rightPawWorld);`);
  replace('approach(rightKeyActive ? 22 : 12, dt)', 'approach(rightGrip || rightKeyActive ? 22 : 12, dt)');
});

adapt('dafeiyuRenderer.ts', replace => {
  replace('  mouseNX: number;', '  mouseNX: number;\n  mouseOnLeft?: boolean;');
});
adapt('catEngine.ts', replace => {
  replace('      mouseNX: this.keyboardOrientation', '      mouseOnLeft: this.boxLeftMouse,\n      mouseNX: this.keyboardOrientation');
  replace('this.animeChibi.resetLeftHandForMouse();', 'this.animeChibi.resetMouseHand(this.boxLeftMouse);');
});
adapt('animeChibi2dRenderer.ts', replace => {
  replace('  public resetLeftHandForMouse(): void {\n    this.leftHand.lastAt = -10000;', `  public resetMouseHand(mouseOnLeft: boolean): void {
    const hand = mouseOnLeft ? this.leftHand : this.rightHand;
    hand.lastAt = -10000;`);
  replace('    const mouseBusy =\n      layout.mouseLeft', '    const mouseOnLeft = layout.mouseOnLeft !== false;\n    const mouseBusy =\n      layout.mouseLeft');
  replace(`      const curCharX = charX + metrics.mouseShiftTyping;
      const comfortX = Math.max(curCharX - 24, Math.min(curCharX + 140, pt.x));
      const comfortY = Math.min(layout.kbCenterY + 18, pt.y);
      this.rightHand.tx = comfortX;
      this.rightHand.ty = comfortY;
      this.rightHand.lastAt = now;
      this.rightHand.squash = 1;
      this.rightHand.heldVks.add(vk);`, `      const sign = mouseOnLeft ? 1 : -1;
      const curCharX = charX + sign * metrics.mouseShiftTyping;
      const comfortX = curCharX + sign * Math.max(-24, Math.min(140, sign * (pt.x - curCharX)));
      const comfortY = Math.min(layout.kbCenterY + 18, pt.y);
      const typingHand = mouseOnLeft ? this.rightHand : this.leftHand;
      typingHand.tx = comfortX;
      typingHand.ty = comfortY;
      typingHand.lastAt = now;
      typingHand.squash = 1;
      typingHand.heldVks.add(vk);`);
  replace('      this.bodyShiftTarget = baseShift + (layout.mouseNX - 0.5) * 10;\n      this.bodyTiltTarget = -0.055;', `      const sign = layout.mouseOnLeft === false ? -1 : 1;
      this.bodyShiftTarget = sign * baseShift + (layout.mouseNX - 0.5) * 10;
      this.bodyTiltTarget = -0.055 * sign;`);
  replace(`    const leftTyping =
      !layout.privacyMode &&
      !mouseMode &&`, `    const mouseOnLeft = layout.mouseOnLeft !== false;
    const leftTyping =
      !layout.privacyMode &&
      (!mouseMode || !mouseOnLeft) &&`);
  replace(`    const rightTyping =
      !layout.privacyMode &&`, `    const rightTyping =
      !layout.privacyMode &&
      (!mouseMode || mouseOnLeft) &&`);
  replace(`      if (mouseMode) {
        const pressOff`, `      if (mouseMode && mouseOnLeft) {
        const pressOff`);
  replace(`      } else {
        lTargetX = layout.mouseBtnX + 2;
        lTargetY = layout.mouseBtnY - 5;
      }
      if (rightTyping) {`, `      } else if (mouseOnLeft) {
        lTargetX = layout.mouseBtnX + 2;
        lTargetY = layout.mouseBtnY - 5;
      } else {
        lTargetX = shL.x - 36;
        lTargetY = layout.kbCenterY - layout.kbHeight * 0.16;
      }
      if (mouseMode && !mouseOnLeft) {
        const pressOff = layout.mouseLeft || layout.mouseRight ? 2.5 : 0;
        rTargetX = layout.mouseBtnX - 2;
        rTargetY = layout.mouseBtnY - 4 + pressOff;
      } else if (rightTyping) {`);
  replace(`      } else {
        rTargetX = shR.x + 36;`, `      } else if (!mouseOnLeft) {
        rTargetX = layout.mouseBtnX - 2;
        rTargetY = layout.mouseBtnY - 5;
      } else {
        rTargetX = shR.x + 36;`);
  replace(`          : 'mouse';\n    const rightPose`, `          : mouseOnLeft ? 'mouse' : 'key';\n    const rightPose`);
  replace(`        : 'key';\n\n    this.drawAnimeSleeveAndHand(`, `        : !inTypingSession && !mouseOnLeft ? 'mouse' : 'key';\n\n    this.drawAnimeSleeveAndHand(`);
  replace(`      rightPose,
      this.rightHand.squash,
      146,
      rightTyping && (this.rightHand.squash > 0.15 || this.rightHand.heldVks.size > 0),`, `      rightPose,
      this.rightHand.squash,
      rightPose === 'mouse' ? maxMouseReach : 146,
      rightPose === 'mouse'
        ? layout.mouseLeft || layout.mouseRight
        : rightTyping && (this.rightHand.squash > 0.15 || this.rightHand.heldVks.size > 0),`);
  replace(`    const layoutKey = layout.keyboardLayout ?? (layout.is108 ? '108' : '65');`, `    const layoutKey = (layout.keyboardLayout ?? (layout.is108 ? '108' : '65')) + (layout.mouseOnLeft === false ? ':right' : ':left');`);
});
