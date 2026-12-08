import fs from 'node:fs';
import path from 'node:path';

const src = path.join(process.argv[2], 'src');

function adapt(file, edits) {
  const target = path.join(src, file);
  let source = fs.readFileSync(target, 'utf8').replaceAll('\r\n', '\n');
  for (const [before, after] of edits) {
    if (source.split(before).length !== 2) throw new Error('KuroCat foreleg adaptation anchor: ' + file + ' ' + before);
    source = source.replace(before, () => after);
  }
  fs.writeFileSync(target, source);
}

// Forelegs ported from KuroCat v5.2.2, commit 56293a599b7116c734c5afd1eac82b2638b0c7f5 (MIT).
adapt('catEngine3d.ts', [
  [`    hand: THREE.Vector3;
  }> = [];`,
   `    hand: THREE.Vector3;
    mouseBlend: number;
  }> = [];`],
  [`        // Cozy mid-lower plush flank shoulder (matches approved 2D 0.65/±43 proportions — shorter, cuter arms!)
        shoulderLocal: new THREE.Vector3(s * 0.54, 0.78, 0.22),`,
   '        shoulderLocal: new THREE.Vector3(s * 0.35, 0.86, 0.38),'],
  [`        hand: new THREE.Vector3(),
      });`,
   `        hand: new THREE.Vector3(),
        mouseBlend: 0,
      });`],
  [`        segments: 16,
        radial: 10,
        fill: this.furSystem.createMaterial('ARM', s),
        capGeoStart: this.capGeoStart,
        capGeoEnd: this.capGeoEnd,
        order: 18,
      });
`,
   `        segments: 20,
        radial: 12,
        fill: this.furSystem.createMaterial('ARM', s),
        capGeoStart: this.capGeoStart,
        capGeoEnd: this.capGeoEnd,
        order: 18,
        capStart: false,
      });
`],
  ['      this.tmpPawLocal.set(paw.side * 0.24, 0.16 - this.sleepAmt * 0.06, 0.54);',
   `      const tuckChubby = this.currentContour.bodyChubbiness;
      this.tmpPawLocal.set(paw.side * 0.24 * tuckChubby, 0.16 - this.sleepAmt * 0.06, 0.56 * tuckChubby);`],
  [`    this.catRoot.updateMatrixWorld(true);
    for (const arm of this.arms) {
      const pawTrack = arm.s < 0 ? this.paws.L : this.paws.R;
      this.tmpPawLocal.set(arm.s * 0.24, 0.16, 0.54);
      this.attachLocal(this.tmpPawLocal, pawTrack.pos);
      pawTrack.last.copy(pawTrack.pos);
      pawTrack.spring.x.copy(pawTrack.pos);
      pawTrack.spring.v.set(0, 0, 0);
      this.attachLocal(arm.shoulderLocal, arm.shoulder);
      arm.hand.copy(pawTrack.pos);
      arm.c1.copy(arm.shoulder).lerp(arm.hand, 0.36);
      arm.c2.copy(arm.shoulder).lerp(arm.hand, 0.72);
`,
   `    this.catRoot.updateMatrixWorld(true);
    const restChubby = this.currentContour.bodyChubbiness;
    for (const arm of this.arms) {
      const pawTrack = arm.s < 0 ? this.paws.L : this.paws.R;
      arm.mouseBlend = 0;
      arm.shoulderLocal.set(arm.s * 0.35 * restChubby, 0.86, 0.38 * restChubby);
      this.tmpPawLocal.set(arm.s * 0.24 * restChubby, 0.16, 0.56 * restChubby);
      this.attachLocal(this.tmpPawLocal, pawTrack.pos);
      pawTrack.last.copy(pawTrack.pos);
      pawTrack.spring.x.copy(pawTrack.pos);
      pawTrack.spring.v.set(0, 0, 0);
      this.attachLocal(arm.shoulderLocal, arm.shoulder);
      arm.hand.copy(pawTrack.pos);
      arm.c1.copy(arm.shoulder).lerp(arm.hand, 0.36);
      arm.c1.x += arm.s * 0.055 * restChubby;
      arm.c1.y -= 0.02;
      arm.c1.z += 0.105 * restChubby;
      arm.c2.copy(arm.shoulder).lerp(arm.hand, 0.72);
      arm.c2.x += arm.s * 0.022 * restChubby;
      arm.c2.y -= 0.02;
      arm.c2.z += 0.082 * restChubby;
`],
  [`        (uu) => mix(0.118, 0.082, smoothstep(0.0, 0.88, uu)) * mix(1.0, 0.76, 1 - uu * 0.4),
      );
      arm.paw.position.set(arm.hand.x, arm.hand.y - 0.010, arm.hand.z + 0.014);
      arm.paw.scale.set(0.120, 0.078, 0.112);
`,
   `        (uu) => {
          const swell = 1 + 0.20 * Math.sin((clamp(uu, 0, 0.84) / 0.84) * Math.PI);
          return (
            mix(0.142, 0.102, smoothstep(0.12, 0.96, uu)) *
            swell *
            mix(0.80, 1.0, smoothstep(0.0, 0.18, uu))
          );
        },
      );
      arm.paw.position.set(arm.hand.x, arm.hand.y - 0.006, arm.hand.z + 0.016);
      arm.paw.scale.set(0.138, 0.092, 0.128);
`],
  [`    const scruffBlend = scruff * peekCalm;
    for (const arm of this.arms) {
      const pawTrack = arm.s < 0 ? this.paws.L : this.paws.R;
      this.attachLocal(arm.shoulderLocal, arm.shoulder);
      arm.hand.copy(pawTrack.pos);

      const tuck = pawTrack.tuckWeight;
      const onMouse = (arm.s < 0) === this.boxLeftMouse && mousing;
`,
   `    const scruffBlend = scruff * peekCalm;
    const armChubby = this.currentContour.bodyChubbiness;
    for (const arm of this.arms) {
      const pawTrack = arm.s < 0 ? this.paws.L : this.paws.R;
      const tuck = pawTrack.tuckWeight;
      const onMouse = (arm.s < 0) === this.boxLeftMouse && mousing;
      arm.mouseBlend += ((onMouse ? 1 : 0) - arm.mouseBlend) * approach(14, dt);
      const mb = arm.mouseBlend;

      // Glide shoulder smoothly along the rounded upper-front ribcage:
      // - Seated front (tuck=1): (s*0.35, 0.86, 0.38) -> plump "( |   | )" seated front legs
      // - Active/mouse (tuck=0): slides gently outward along ribcage so stretched arms emerge seamlessly with zero flank poke-through
      arm.shoulderLocal.set(
        arm.s * mix(mix(0.40, 0.42, mb), 0.35, tuck) * armChubby,
        mix(mix(0.82, 0.80, mb), 0.86, tuck),
        mix(mix(0.32, 0.28, mb), 0.38, tuck) * armChubby,
      );
      this.attachLocal(arm.shoulderLocal, arm.shoulder);
      arm.hand.copy(pawTrack.pos);

`],
  [`      const reach = arm.shoulder.distanceTo(arm.hand);
      const flareScale = (1 - tuck * 0.85) * (1 - scruffBlend * 0.86);
      const lift =
        mix(0.24, 0.06, clamp((reach - 0.85) / 0.85, 0, 1)) *
        (1 - tuck * 0.65) *
        (1 - scruffBlend * 0.85) *
        peekCalm;

      this.tmpArmOff.set(
        arm.s * (onMouse ? 0.09 : mix(0.14 * flareScale, 0.20, privacyCover)) * peekCalm,
        ((-0.06 - 0.05 * scruffBlend) * (1 - privacyCover) - 0.04 * privacyCover) * peekCalm +
          lift * 0.32 * (1 - privacyCover),
        (mix(mix(0.18, 0.02, tuck) * (1 - scruffBlend * 0.65) + 0.05 * scruffBlend, 0.14, privacyCover)) *
          peekCalm,
      );
      arm.c1.copy(arm.shoulder).lerp(arm.hand, 0.36).add(this.tmpArmOff);

      this.tmpArmOff.set(
        arm.s * (onMouse ? 0.05 : mix(0.05 * (1 - tuck) * (1 - scruffBlend * 0.85), 0.10, privacyCover)) * peekCalm,
        (lift * 0.85 - 0.02 * scruffBlend) * (1 - privacyCover) * peekCalm - 0.07 * privacyCover * peekCalm,
        (mix(mix(0.12, 0.02, tuck) * (1 - scruffBlend * 0.65) + 0.03 * scruffBlend, 0.06, privacyCover)) *
          peekCalm,
      );
      arm.c2.copy(arm.shoulder).lerp(arm.hand, 0.72).add(this.tmpArmOff);

`,
   `      const reach = arm.shoulder.distanceTo(arm.hand);
      // Gentle volume-conserving stretch thinning: keeps active poses plush & well-proportioned,
      // only subtly sleeker when stretched far onto mouse / far keys / stretch (never skinny!)
      const restReach = 0.78;
      const stretchThin = clamp(Math.pow(restReach / Math.max(reach, restReach), 0.28), 0.82, 1.0);

      const flareScale = (1 - tuck * 0.85) * (1 - scruffBlend * 0.86);
      const lift =
        mix(0.20, 0.05, clamp((reach - 0.85) / 0.85, 0, 1)) *
        (1 - tuck * 0.65) *
        (1 - scruffBlend * 0.85) *
        peekCalm;

      const activeC1X = mix(mix(0.065 * flareScale, 0.16, privacyCover), 0.04, mb * (1 - privacyCover));
      const activeC1Y =
        (-0.05 - 0.05 * scruffBlend) * (1 - privacyCover) -
        0.04 * privacyCover +
        lift * 0.30 * (1 - privacyCover);
      const activeC1Z = mix(
        mix(0.16, 0.11, mb) * (1 - scruffBlend * 0.50) + 0.08 * scruffBlend,
        0.16,
        privacyCover,
      );

      this.tmpArmOff.set(
        arm.s * mix(activeC1X, 0.055 * armChubby, tuck) * peekCalm,
        mix(activeC1Y, -0.02, tuck) * peekCalm,
        mix(activeC1Z, 0.105 * armChubby, tuck) * peekCalm,
      );
      arm.c1.copy(arm.shoulder).lerp(arm.hand, 0.36).add(this.tmpArmOff);

      const activeC2X = mix(
        mix(0.035 * (1 - scruffBlend * 0.85), 0.09, privacyCover),
        0.02,
        mb * (1 - privacyCover),
      );
      const activeC2Y = (lift * 0.80 - 0.02 * scruffBlend) * (1 - privacyCover) - 0.07 * privacyCover;
      const activeC2Z = mix(
        mix(0.10, 0.08, mb) * (1 - scruffBlend * 0.45) + 0.06 * scruffBlend,
        0.06,
        privacyCover,
      );

      this.tmpArmOff.set(
        arm.s * mix(activeC2X, 0.022 * armChubby, tuck) * peekCalm,
        mix(activeC2Y, -0.02, tuck) * peekCalm,
        mix(activeC2Z, 0.082 * armChubby, tuck) * peekCalm,
      );
      arm.c2.copy(arm.shoulder).lerp(arm.hand, 0.72).add(this.tmpArmOff);

`],
  [`        // Cute chubby plush kitten arms (keep wrist plump & flush across bezel in Edge-Peek!)
        (u) =>
          mix(0.118, mix(0.082, 0.094, peek), smoothstep(0.0, 0.88, u)) *
          mix(1.0, 0.76, tuck * (1 - u * 0.4)) *
          mix(1.0, 0.88, scruffBlend * (1 - u * 0.35)) *
          mix(1.0, 0.96, peek),
      );

      // Soft sculpted plush paw resting cleanly right behind top edge of keyboard when calm,
      // lifted upright covering both eyes in privacy mode, drooping when scruffed, or gripping screen border!
      const pawScale = mix(1.0, 0.94, tuck);
      arm.paw.position.set(
        arm.hand.x,
        arm.hand.y - 0.010 * peekCalm * (1 - privacyCover) + 0.028 * privacyCover,
        arm.hand.z + 0.014 * peekCalm * (1 - privacyCover) + 0.024 * privacyCover,
      );
      arm.paw.scale.set(
        mix(mix(mix(0.126, 0.114, scruffBlend), 0.102, peek), 0.168, privacyCover) * pawScale,
        mix(mix(mix(0.080, 0.094, scruffBlend), 0.142, peek), 0.084, privacyCover) * pawScale,
        mix(mix(0.118, 0.112, scruffBlend), 0.158, privacyCover) * pawScale,
      );
`,
   `        // Seated "( |   | )" plump front legs seamlessly morphing into plush active arms (flush bezel wrist in Edge-Peek!)
        (u) => {
          const activeR =
            mix(0.144, mix(0.100, 0.102, peek), smoothstep(0.0, 0.88, u)) *
            mix(stretchThin, 1.0, peek) *
            mix(mix(0.84, 1.0, smoothstep(0.0, 0.14, u)), 1.0, peek);
          const swell = 1 + 0.20 * Math.sin((clamp(u, 0, 0.84) / 0.84) * Math.PI);
          const tuckR =
            mix(0.142, 0.102, smoothstep(0.12, 0.96, u)) *
            swell *
            mix(0.80, 1.0, smoothstep(0.0, 0.18, u));
          return (
            mix(activeR, tuckR, tuck) *
            mix(1.0, 0.92, scruffBlend * (1 - u * 0.35)) *
            mix(1.0, 0.96, peek)
          );
        },
      );

      // Soft sculpted plush paw (slightly fuller & cuter across rest + active poses, flush over mouse/keys/bezel!)
      const stretchPawMul = mix(
        mix(1.0, 0.96, clamp((1 - stretchThin) / 0.18, 0, 1)),
        1.0,
        Math.max(tuck, peek),
      );
      const pawScale = mix(1.0, 0.96, tuck) * stretchPawMul;
      arm.paw.position.set(
        arm.hand.x,
        arm.hand.y - 0.006 * peekCalm * (1 - privacyCover) + 0.028 * privacyCover,
        arm.hand.z + 0.016 * peekCalm * (1 - privacyCover) + 0.024 * privacyCover,
      );
      arm.paw.scale.set(
        mix(mix(mix(0.144, 0.130, scruffBlend), 0.108, peek), 0.172, privacyCover) * pawScale,
        mix(mix(mix(0.095, 0.106, scruffBlend), 0.150, peek), 0.088, privacyCover) * pawScale,
        mix(mix(0.134, 0.126, scruffBlend), 0.162, privacyCover) * pawScale,
      );
`],
]);

adapt('furShader3d.ts', [
  ['  float rootK = 1.0 - smoothstep(0.0, 0.28, along);\n  float rootPush = 0.34 * rootK * rootK;',
   '  float rootK = 1.0 - smoothstep(0.0, 0.22, along);\n  float rootPush = 0.07 * rootK * rootK;'],
  ['        if (uIsDarkFur > 0.5) {', `        #ifdef ARM
          float armRootAlpha = smoothstep(0.02, 0.24, vAlong);
          if (armRootAlpha < 0.01) discard;
          float armRootBlend = 1.0 - smoothstep(0.04, 0.38, vAlong);
          keyLit = mix(keyLit, max(keyLit, 0.50), armRootBlend * 0.65);
        #endif

        if (uIsDarkFur > 0.5) {`],
  ['        ${plushFragmentColor}', `        \${plushFragmentColor}
        #ifdef ARM
          gl_FragColor.a *= armRootAlpha;
        #endif`],
  ['      transparent: shellFraction > 0,', "      transparent: shellFraction > 0 || part === 'ARM',"],
]);
