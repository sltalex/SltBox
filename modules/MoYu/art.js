// Procedural sprites: koi, fins, turtles, butterflies, frogs and small props, painted once into canvases.
(function (root) {
  'use strict';
  const { BODY, randomSeed, fishPalette } = root.PondCore;
  const TAU = Math.PI * 2;
  const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
  const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
  const mix = (a, b, t) => a + (b - a) * t;
  const hex = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  function canvas(w, h) { const c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h)); return c; }

  function valueNoise(seed) {
    const r = randomSeed(seed * 7919 + 17), perm = new Uint8Array(512), vals = new Float32Array(256);
    for (let i = 0; i < 256; i++) { perm[i] = i; vals[i] = r(); }
    for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)), t = perm[i]; perm[i] = perm[j]; perm[j] = t; }
    for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
    return (x, y) => {
      const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
      const X = xi & 255, Y = yi & 255, a = vals[perm[perm[X] + Y]], b = vals[perm[perm[X + 1] + Y]], c = vals[perm[perm[X] + Y + 1]], d = vals[perm[perm[X + 1] + Y + 1]];
      return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
    };
  }
  function fbm(n, x, y, oct = 4) { let s = 0, a = .5, f = 1, t = 0; for (let i = 0; i < oct; i++) { s += a * n(x * f + i * 17.3, y * f - i * 9.1); t += a; a *= .5; f *= 2.03; } return s / t; }

  // ---------- Koi ----------
  const girthOf = seed => .93 + randomSeed(seed + 3)() * .14;
  // Dorsal silhouettes, not the tall flank silhouettes seen in aquarium photographs.
  // Length is snout to caudal peduncle; tails occupy the rest of the shared atlas cell.
  const FISH_FORMS = {
    koi: { tailType: 'forked', length: 64, width: 9.4, peak: .4, front: .55, stalk: .25, tailRoot: -24, tailWidth: 12, tailBase: 2.8, tailNotch: -43, eyeX: 25.8, eye: 1.2, gillX: 18.6, scales: 1 },
    fantail: { tailType: 'double-fan', length: 46, width: 12.2, peak: .4, front: .65, stalk: .18, tailRoot: -9, tailWidth: 13, tailBase: 3.2, tailNotch: -42, eyeX: 26.6, eye: 1.25, gillX: 19.5, scales: 1 },
    comet: { tailType: 'long-single', length: 55, width: 7.2, peak: .37, front: .55, stalk: .23, tailRoot: -18, tailWidth: 12.2, tailBase: 2.1, tailNotch: -34, eyeX: 25.4, eye: 1.45, gillX: 20, scales: .85 },
    medaka: { tailType: 'rounded', length: 64, width: 4.35, peak: .28, front: .43, stalk: .3, tailRoot: -27, tailWidth: 6.5, tailBase: 1.3, tailNotch: -55, eyeX: 28, eye: .96, gillX: 23, scales: .5 },
    guppy: { tailType: 'fan', length: 44, width: 4.75, peak: .33, front: .5, stalk: .2, tailRoot: -7, tailWidth: 12.8, tailBase: 1.2, tailNotch: -56, eyeX: 28, eye: .9, gillX: 24, scales: .6 },
    // Arowana: elongated body, deep shoulder, large overlapping scales and broad fan tail.
    dragon: { tailType: 'arowana', length: 74, width: 8.15, peak: .46, front: .68, stalk: .16, tailRoot: -25, tailWidth: 13.6, tailBase: 2.8, tailNotch: -45, eyeX: 29.2, eye: 1.18, gillX: 21.2, scales: 1.42 }
  };
  // Half the body's width seen from above, at body x (nose +34 → tail root). A koi's head is a rounded wedge,
  // clearly narrower than the body; the body swells to its widest over the pectoral fins and front of the
  // dorsal fin (about two fifths back), then tapers to a thick tail stalk.
  function halfWidth(x, girth, shape) {
    const form = FISH_FORMS[shape] || FISH_FORMS.koi, t = (BODY.nose - x) / form.length;
    if (t < 0 || t > 1) return 0;
    const peak = form.peak, W = form.width * girth;
    const end = t > .97 ? Math.sqrt(Math.max(0, 1 - ((t - .97) / .03) ** 2)) : 1;
    // Each species gets a different dorsal silhouette, not merely a different scale multiplier.
    if (shape === 'dragon') {
      // Arowana: one continuous silhouette — a blunt prow eases into a full shoulder,
      // stays buoyant through the middle, then narrows over a long distance into the
      // peduncle. Avoid multiplying several short ramps: that makes the flank read as
      // angular joints instead of a single elegant sweep.
      const head = .3 + .7 * smooth(0, .3, t);
      const shoulder = 1 + .1 * Math.exp(-(((t - .34) / .27) ** 2));
      const taper = 1 - .77 * smooth(.48, .99, t);
      const waist = 1 - .035 * smooth(.72, .98, t);
      return W * head * shoulder * taper * waist * end;
    }
    if (shape === 'fantail') {
      // Ryukin: a soft egg-shaped body. The shoulder rises broadly rather than
      // stepping up, the back remains full through the centre, and the rear rolls
      // into the tail root with a long eased curve.
      const head = .23 + .77 * smooth(0, .3, t);
      const dome = 1 + .1 * Math.exp(-(((t - .43) / .29) ** 2));
      const rear = 1 - .64 * smooth(.6, 1, t);
      const belly = 1 + .02 * Math.exp(-(((t - .57) / .25) ** 2));
      return W * head * dome * rear * belly * end;
    }
    if (shape === 'comet') {
      // Comet goldfish: a round head, slim shoulder and a long, clean taper toward the single tail.
      const head = .46 + .54 * smooth(0, .22, t);
      const snout = t < .085 ? .42 + .58 * Math.sqrt(Math.max(0, 1 - ((.085 - t) / .085) ** 2)) : 1;
      return W * head * snout * (1 - .38 * smooth(.42, .98, t)) * end;
    }
    if (shape === 'guppy') {
      // Guppy: tiny narrow trunk; the oversized tail should remain the dominant silhouette.
      const head = .18 + .82 * smooth(0, .24, t);
      return W * head * (1 - .32 * smooth(.4, .98, t)) * end;
    }
    if (shape === 'medaka') {
      // Medaka: nearly uniform slim body with only a modest shoulder and a very fine tail root.
      const head = .22 + .78 * smooth(0, .25, t);
      return W * head * (1 - .25 * smooth(.48, .98, t)) * end;
    }
    // Koi: a substantial wedge, widest in the front half and gently tapered behind the dorsal fin.
    if (t < peak) { const s = t / peak; return W * Math.pow(1 - (1 - s) * (1 - s), form.front) * end; }
    return W * (1 - (1 - form.stalk) * smooth(peak, .97, t)) * end;
  }
  const hash = n => { const v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); };
  // Overlapping scales laid on the round back: rows follow arc length across the body, so they squeeze toward
  // the flanks. The visible scale is the most forward one covering the point (free edges point to the tail).
  // Writes into SC: r = distance from its centre (1 = free edge), id, its centre in body coordinates, and
  // dx = how far forward of its centre the point lies (−1 tail side … +1 head side, where it tucks under its neighbour).
  const SC = { r: 2, id: 0, x: 0, y: 0, dx: 0 };
  function scaleAt(x, y, w, size = 1, shape = 'koi') {
    const dragon = shape === 'dragon', small = shape === 'medaka' || shape === 'guppy';
    const ys = Math.asin(Math.max(-.999, Math.min(.999, y / w))) * w;
    const sx = (dragon ? 2.7 : small ? 1.15 : 1.85) * size, sy = (dragon ? 2.2 : small ? .95 : 1.55) * size, R = sx * (dragon ? .78 : .74), row = Math.round(ys / sy);
    let best = -1e9; SC.r = 2;
    for (let rr = row - 1; rr <= row + 1; rr++) {
      const cy = rr * sy, off = (rr & 1) ? sx * .5 : 0, col = Math.round((x - off) / sx);
      for (let cc = col - 1; cc <= col + 1; cc++) {
        // Real scales are not a perfect lattice: each sits a little off its neighbours.
        const cx = cc * sx + off + (hash(rr * 13.1 + cc * 7.7) - .5) * sx * .22, d = Math.hypot(x - cx, ys - cy - (hash(rr * 5.3 - cc * 11.9) - .5) * sy * .18);
        if (d < R && cx > best) { best = cx; SC.r = d / R; SC.id = rr * 997 + cc; SC.x = cx; SC.dx = (x - cx) / R; SC.y = Math.sin(Math.max(-1.5, Math.min(1.5, cy / w))) * w; }
      }
    }
    return SC.r <= 1;
  }
  // Raw pattern fields, positive inside a patch: out[0] red (hi), out[1] black (sumi).
  function patternFor(kind, seed) {
    const r = randomSeed(seed + 11), n = valueNoise(seed), n2 = valueNoise(seed + 101);
    const ox = r() * 50, oy = r() * 50, th = .5 + (r() - .5) * .12 + (kind === 'sanke' ? .03 : 0), headRed = r() < .75, band = r() * TAU, split = r() < .5 ? -1 : 1;
    const tx = 23.5 + r() * 1.5, tr = 5.6 + r() * 1.1;
    return (x, y, w, out) => {
      const v = Math.max(-1, Math.min(1, y / Math.max(w, .5)));
      out[0] = -1; out[1] = -1;
      if (kind === 'kohaku' || kind === 'sanke' || kind === 'comet') {
        let val = fbm(n, x * .075 + ox, v * 1.05 + oy) + .14 * Math.sin(x * .16 + band);
        if (headRed) val += .2 * smooth(17, 25, x);
        out[0] = val - th - .6 * smooth(30.5, 33.5, x) - .08 * smooth(.7, 1, Math.abs(v));
        if (kind === 'sanke') out[1] = fbm(n2, x * .2 + ox, v * 1.8 + oy, 3) - .72 - .3 * smooth(13, 19, x);
      } else if (kind === 'utsuri') {
        const val = fbm(n, x * .06 + ox, v * .9 + oy) + .12 * Math.sin(x * .13 + band) + .35 * smooth(17, 21, x) * smooth(-.15, .15, split * v + (x - 26) * .12);
        out[1] = val - th - .04;
      } else if (kind === 'tancho') out[0] = (tr - Math.hypot(x - tx, y) - (n(x * .5 + ox, y * .5 + oy) - .5) * 1.4) * .06;
    };
  }
  // Heavy per-pixel layers, cached per palette/seed/resolution; marks are composited on top cheaply.
  const layerCache = new Map();
  function fishLayers(palette, seed, ppu) {
    const key = `${palette}:${seed}:${ppu}`;
    if (layerCache.has(key)) return layerCache.get(key);
    const pal = fishPalette({ palette }), kind = pal.kind, girth = girthOf(seed), pattern = patternFor(kind, seed), grain = valueNoise(seed + 7);
    const W = Math.round(BODY.width * ppu), H = Math.round(BODY.half * 2 * ppu), N = W * H;
    const albedo = new ImageData(W, H), shade = new Float32Array(N), spec = new Float32Array(N), fin = new ImageData(W, H);
    const base = hex(pal.base), hiC = hex(pal.spot), sumiC = hex(pal.second || pal.spot), finC = hex(pal.fin);
    // Hi is deepest in the middle of a patch and turns orange toward its edges.
    const hiDeep = hiC.map(c => c * .86), hiEdge = hiC.map((c, i) => mix(c, [238, 128, 74][i], .35));
    const form = FISH_FORMS[pal.shape] || FISH_FORMS.koi;
    const metal = kind === 'ogon', dark = kind === 'karasu', red = kind === 'benigoi', dragon = pal.shape === 'dragon', medaka = pal.shape === 'medaka', guppy = pal.shape === 'guppy', fantail = pal.shape === 'fantail', patterned = ['kohaku', 'sanke', 'utsuri', 'tancho', 'comet'].includes(kind);
    const P = [0, 0], Q = [0, 0], T = [0, 0], ped = [0, 0];
    pattern(form.tailRoot, 0, 3, ped);
    for (let py = 0; py < H; py++) {
      const y = (py + .5) / ppu - BODY.half;
      for (let px = 0; px < W; px++) {
        const x = (px + .5) / ppu + BODY.left, i = py * W + px, j = i * 4, w = halfWidth(x, girth, pal.shape), ay = Math.abs(y);
        if (w > 0) {
          const cov = clamp01((w - ay) * ppu + .5);
          if (cov > 0) {
            const v = Math.max(-1, Math.min(1, y / w)), nz = Math.sqrt(Math.max(0, 1 - v * v)), g = .96 + .08 * fbm(grain, x * .35, y * .35, 2);
            // Scales cover the body from behind the gill covers to the tail stalk.
            const scaleZone = (medaka || guppy ? 0 : 1) * smooth(form.gillX, form.gillX - 4, x) * smooth(34 - form.length, 38 - form.length, x) * smooth(.99, .86, Math.abs(v)), onScale = scaleZone > 0 && scaleAt(x, y, w, form.scales, pal.shape);
            // Broad, soft variations in tone, so no colour is ever perfectly flat.
            const mottle = .94 + .12 * fbm(grain, x * .09 + 40, y * .14, 3);
            let c0, c1, c2, hi = 0, sumi = 0;
            if (metal) {
              // Yamabuki ogon: warm gold along the back, deeper amber on the flanks, a softer sheen on the head.
              const k = Math.pow(nz, 1.4);
              c0 = mix(166, 228, k); c1 = mix(104, 172, k); c2 = mix(22, 52, k);
              const head = smooth(18, 28, x) * k; c0 = mix(c0, 234, head * .3); c1 = mix(c1, 184, head * .3); c2 = mix(c2, 84, head * .3);
            } else {
              c0 = base[0]; c1 = base[1]; c2 = base[2];
              if (dark) { const side = smooth(.62, 1, Math.abs(v)) * .5; c0 = mix(c0, 92, side); c1 = mix(c1, 104, side); c2 = mix(c2, 100, side); }
              else if (medaka) {
                const shine = Math.exp(-((v / .24) ** 2)) * smooth(-27, -18, x) * smooth(30, 23, x);
                c0 = mix(c0, hiC[0], shine * .65); c1 = mix(c1, hiC[1], shine * .65); c2 = mix(c2, hiC[2], shine * .65);
              }
              else if (guppy) {
                const rear = smooth(14, -5, x), flank = smooth(.12, .9, Math.abs(v));
                if (kind === 'guppy-blue') {
                  const tuxedo = rear * (.72 + flank * .24), iridescence = Math.exp(-((v / .65) ** 2)) * rear * .48;
                  c0 = mix(mix(c0, sumiC[0], tuxedo), hiC[0], iridescence); c1 = mix(mix(c1, sumiC[1], tuxedo), hiC[1], iridescence); c2 = mix(mix(c2, sumiC[2], tuxedo), hiC[2], iridescence);
                } else {
                  const orange = Math.exp(-(((x - 13) / 4) ** 2 + ((ay - w * .55) / 1.5) ** 2)) + .8 * Math.exp(-(((x - 1) / 3.5) ** 2 + ((y + w * .3) / 1.6) ** 2));
                  const spots = smooth(.7, .86, grain(x * .5 + 30, y * .8)) * rear * flank;
                  c0 = mix(mix(c0, hiC[0], clamp01(orange)), sumiC[0], spots); c1 = mix(mix(c1, hiC[1], clamp01(orange)), sumiC[1], spots); c2 = mix(mix(c2, hiC[2], clamp01(orange)), sumiC[2], spots);
                }
              }
              else if (red) {
                // Beni: a deep crimson ridge along the back that warms to scarlet and orange down the flanks; the head is a little lighter.
                const flank = smooth(.15, .95, Math.abs(v)), head = smooth(16, 24, x);
                c0 = mix(mix(176, 222, flank), 214, head * .5); c1 = mix(mix(34, 70, flank), 66, head * .5); c2 = mix(mix(26, 42, flank), 44, head * .5);
              }
              else if (dragon) {
                // Metallic lateral plates: darker dorsal ridge, bright flank and a warm reflected belly.
                const flank = smooth(.04, .92, Math.abs(v)), shoulder = smooth(12, 24, x), tail = smooth(-34, -22, x);
                const shine = .18 + .34 * flank + .12 * shoulder;
                c0 = mix(base[0], hiC[0], shine); c1 = mix(base[1], hiC[1], shine); c2 = mix(base[2], hiC[2], shine);
                const belly = smooth(.05, .95, -v) * .22;
                c0 = mix(c0, base[0] * .62, belly); c1 = mix(c1, base[1] * .62, belly); c2 = mix(c2, base[2] * .62, belly);
                c0 = mix(c0, finC[0], tail * .12); c1 = mix(c1, finC[1], tail * .12); c2 = mix(c2, finC[2], tail * .12);
              }
              else if (!red) { const flank = smooth(.7, 1, Math.abs(v)) * .3 + smooth(29, 33, x) * .3; c0 = mix(c0, 236, flank); c1 = mix(c1, 214, flank); c2 = mix(c2, 202, flank); }
            }
            if (patterned) {
              pattern(x, y, w, P);
              if (onScale) pattern(SC.x, SC.y, w, Q); else { Q[0] = P[0]; Q[1] = P[1]; }
              // The tail-side edge of a patch (kiwa) follows scale outlines; the head-side edge (sashi) is soft,
              // seen through the white scales overlapping it.
              pattern(x + .9, y, w, T);
              const sashi = smooth(0, .025, P[0] - T[0]);
              hi = mix(smooth(-.012, .012, Q[0]), smooth(-.05, .04, P[0]), onScale ? sashi : 1);
              sumi = mix(smooth(-.012, .012, Q[1]), smooth(-.025, .025, P[1]), onScale ? .3 : 1);
              const edge = 1 - smooth(0, .12, P[0]), hc0 = mix(hiDeep[0], hiEdge[0], edge), hc1 = mix(hiDeep[1], hiEdge[1], edge), hc2 = mix(hiDeep[2], hiEdge[2], edge);
              const pale = sashi * (1 - smooth(0, .05, P[0])) * .35;
              c0 = mix(c0, mix(hc0, c0, pale), hi); c1 = mix(c1, mix(hc1, c1, pale), hi); c2 = mix(c2, mix(hc2, c2, pale), hi);
              c0 = mix(c0, sumiC[0], sumi); c1 = mix(c1, sumiC[1], sumi); c2 = mix(c2, sumiC[2], sumi);
            }
            // Each scale carries its own slight tone, which is how scales read from a distance.
            if (onScale) { const tone = 1 + (hash(SC.id + seed) - .5) * (metal ? .1 : red || dark ? .09 : .05) * scaleZone; c0 *= tone; c1 *= tone; c2 *= tone; }
            const mot = mottle;
            c0 *= mot; c1 *= mot; c2 *= mot;
            // The visible part of every scale: its front tucks under the scale ahead and lies in that scale's shadow
            // (the pocket), a band just inside the free rear edge catches the light, and the edge itself is a fine dark line.
            if (onScale) {
              const back = smooth(.1, -.5, SC.dx), pocket = smooth(-.35, .75, SC.dx) * (1 - smooth(.86, 1, SC.r)) * scaleZone;
              const line = smooth(.84, .98, SC.r) * back * scaleZone, margin = smooth(.5, .78, SC.r) * (1 - smooth(.84, .95, SC.r)) * back * scaleZone;
              const inRed = patterned ? hi : red ? 1 : 0, inBlack = dark ? 1 : patterned ? sumi : 0;
              let pd, ld, mg, tint;
              if (dragon) { pd = .18; ld = .11; mg = .15; tint = hiC; }
              else if (metal) { pd = .11; ld = .075; mg = .085; tint = [249, 216, 137]; }
              else if (inBlack > .5) { pd = .14; ld = -.2; mg = .15; tint = [109, 128, 121]; }
              else if (inRed > .5) { pd = .12; ld = .12; mg = .08; tint = [233, 109, 65]; }
              else { pd = .04; ld = .07; mg = .055; tint = [251, 248, 230]; }
              const k = 1 - pocket * pd - line * ld;
              c0 = mix(c0 * k, tint[0], margin * mg); c1 = mix(c1 * k, tint[1], margin * mg); c2 = mix(c2 * k, tint[2], margin * mg);
            }
            // Dorsal fin folded along the back: a dark spine line with a faint translucent membrane beside it.
            const dorsalBack = medaka ? -25 : guppy || fantail ? -7 : dragon ? -22 : -23, dorsalFront = medaka ? -11 : guppy ? 9 : dragon ? -2 : 10;
            const along = smooth(dorsalBack, dorsalBack + 4, x) * smooth(dorsalFront, dorsalFront - 4, x), core = smooth(.6, .1, ay) * along * (dragon ? .2 : .14), mem = smooth(1.7, .6, ay) * along * (.6 + .4 * Math.sin(x * 3.4)) * (guppy ? .2 : dragon ? .16 : .07);
            c0 = mix(mix(c0, finC[0], mem), c0 * .62, core); c1 = mix(mix(c1, finC[1], mem), c1 * .64, core); c2 = mix(mix(c2, finC[2], mem), c2 * .66, core);
            albedo.data[j] = c0 * g; albedo.data[j + 1] = c1 * g; albedo.data[j + 2] = c2 * g; albedo.data[j + 3] = cov * 255;
            const sh = (.72 + .28 * Math.pow(nz, .6)) * (1 - .18 * smooth(.72, 1, Math.abs(v)));
            // A broad satin sheen sits slightly off the spine instead of a white strip down the back.
            const sheen = Math.exp(-(((v + .2) / .42) ** 2));
            let sp = dragon ? .04 * Math.pow(nz, 2) + .045 * sheen : metal ? .018 * Math.pow(nz, 3) + .03 * sheen : (dark ? .018 : .03) * sheen;
            if (onScale) {
              // The light-catching band inside each free edge, stronger on the metallic fish;
              // now and then a single scale is turned just so and flashes.
              const back = smooth(.1, -.5, SC.dx), band = smooth(.5, .76, SC.r) * (1 - smooth(.82, .92, SC.r)) * back * scaleZone;
              const flash = hash(SC.id * 3.1 + seed) > (metal ? .9 : .96) ? (1 - SC.r) * scaleZone : 0;
              if (metal) sp += band * .05 + flash * .04;
              else if (dark) sp += band * .02 + flash * .015;
              else sp += band * .025 + flash * .015;
            }
            sp += smooth(17, 25, x) * sheen * (metal ? .025 : dark ? .015 : .02);
            shade[i] = sh; spec[i] = sp;
          }
        }
        // The caudal silhouette is species-specific: the outline is the first thing the eye reads
        // at pond scale, so tail types do not share one generic koi fork.
        const tailRoot = form.tailRoot, tailLength = tailRoot + 56, tailType = form.tailType || 'forked';
        if (x < tailRoot && x > -57.5) {
          const tailU = clamp01((tailRoot - x) / tailLength);
          const spanCurve = tailType === 'fan' ? .78 : tailType === 'double-fan' ? .58 : tailType === 'rounded' ? .68 : tailType === 'long-single' ? .72 : tailType === 'arowana' ? .66 : .75;
          const span = form.tailBase + (form.tailWidth - form.tailBase) * Math.pow(tailU, spanCurve);
          const lobe = ay / form.tailWidth, wob = (grain(x * .35, y * .35) - .5) * .25;
          const endX = tailType === 'double-fan' ? -52 - 4 * Math.sin(lobe * Math.PI * 3) + 12 * (1 - smooth(0, .14, lobe)) + 4 * smooth(.85, 1, lobe) + wob
            : tailType === 'fan' ? -56 + 6 * lobe * lobe + wob
            : tailType === 'rounded' ? -55 + 3 * lobe * lobe + wob
            : tailType === 'long-single' ? -55 - 2.5 * Math.sin(lobe * Math.PI) + 4 * (1 - smooth(0, .18, lobe)) + wob
            : tailType === 'arowana' ? -57 + 10 * Math.pow(lobe, 1.55) + wob
            : mix(form.tailNotch, -56, smooth(.04, .78, lobe)) + 2.5 * smooth(.85, 1, lobe) + wob;
          const edge = Math.min(span - ay, x - endX, tailRoot - x);
          if (edge > -.6) {
            const th = Math.atan2(y, -(x - tailRoot + 1)), ray = Math.pow(.5 + .5 * Math.cos(th * 43 + tailU * .5), 12), fold = .5 + .5 * Math.sin(th * 10 + tailU * 2);
            const rim = (1 - smooth(.2, 1.2, edge)) * smooth(.25, .6, tailU);
            const cleft = tailType === 'double-fan' ? mix(.18, 1, smooth(.25, 2.1, ay)) : 1;
            const opacityTail = tailType === 'rounded' ? .22 : tailType === 'fan' ? .72 : tailType === 'long-single' ? .56 : tailType === 'arowana' ? .48 : .34;
            const rayStrength = tailType === 'rounded' ? .045 : tailType === 'arowana' ? .075 : .095;
            const a = clamp01((edge + .6) / 1.2) * (mix(.74, opacityTail, tailU) + ray * rayStrength + rim * .1 - fold * .045) * cleft;
            const base2 = clamp01(1 - (tailRoot - x) / 7), pedHi = ped[0] > 0 ? 1 : 0, pedSumi = ped[1] > 0;
            let f0 = finC[0], f1 = finC[1], f2 = finC[2];
            f0 = mix(f0, mix(base[0], hiC[0], pedHi), base2 * .8); f1 = mix(f1, mix(base[1], hiC[1], pedHi), base2 * .8); f2 = mix(f2, mix(base[2], hiC[2], pedHi), base2 * .8);
            if (tailType === 'long-single') { f0 = Math.min(255, f0 * 1.05 + 10); f1 = Math.min(255, f1 * 1.04 + 7); f2 = Math.min(255, f2 + 3); }
            if (pedSumi) { f0 = mix(f0, sumiC[0], base2 * .7); f1 = mix(f1, sumiC[1], base2 * .7); f2 = mix(f2, sumiC[2], base2 * .7); }
            if (tailType === 'fan') {
              const lace = Math.pow(.5 + .5 * Math.cos(th * 35 + Math.sin(tailU * 20) * 1.8 + seed), 8) * smooth(.2, .4, tailU);
              const freckle = smooth(.61, .74, grain(x * .65 + 50, y * .75 + 10)) * smooth(.25, .5, tailU);
              const darkMark = clamp01(lace * .5 + freckle * .7 + rim * .25);
              f0 = mix(f0, sumiC[0], darkMark); f1 = mix(f1, sumiC[1], darkMark); f2 = mix(f2, sumiC[2], darkMark);
            }
            const lift = ray * (metal ? 18 : 13) + rim * 6;
            fin.data[j] = Math.min(255, f0 + lift); fin.data[j + 1] = Math.min(255, f1 + lift); fin.data[j + 2] = Math.min(255, f2 + lift * (metal ? .6 : 1)); fin.data[j + 3] = clamp01(a) * 255;
          }
        }
      }
    }
    const layers = { W, H, ppu, girth, albedo, shade, spec, fin, kind, pal };
    if (layerCache.size > 90) layerCache.delete(layerCache.keys().next().value);
    layerCache.set(key, layers);
    return layers;
  }
  function fishSprite(f, ppu = 3.5, out) {
    const L = fishLayers(f.palette, f.seed, ppu), { W, H } = L;
    const c = out && out.width === W && out.height === H ? out : canvas(W, H), ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, W, H);
    let alb = L.albedo.data;
    if (f.marks && f.marks.length) {
      ctx.putImageData(L.albedo, 0, 0);
      ctx.globalCompositeOperation = 'source-atop';
      for (const m of f.marks) { ctx.beginPath(); ctx.arc((m.x - BODY.left) * ppu, (m.y + BODY.half) * ppu, m.r * ppu, 0, TAU); ctx.fillStyle = m.color; ctx.fill(); }
      ctx.globalCompositeOperation = 'source-over';
      alb = ctx.getImageData(0, 0, W, H).data;
    }
    const out2 = ctx.createImageData(W, H), o = out2.data, fin = L.fin.data;
    for (let i = 0, j = 0; i < W * H; i++, j += 4) {
      const ba = alb[j + 3] / 255, fa = fin[j + 3] / 255, a = ba + fa * (1 - ba);
      if (a <= 0) continue;
      const sh = L.shade[i], sp = L.spec[i] * 255, k = fa * (1 - ba);
      o[j] = (Math.min(255, alb[j] * sh + sp) * ba + fin[j] * k) / a;
      o[j + 1] = (Math.min(255, alb[j + 1] * sh + sp) * ba + fin[j + 1] * k) / a;
      o[j + 2] = (Math.min(255, alb[j + 2] * sh + sp * .96) * ba + fin[j + 2] * k) / a;
      o[j + 3] = a * 255;
    }
    ctx.putImageData(out2, 0, 0);
    // Details: gill covers, nostrils, barbels, a glossy head and the eyes.
    ctx.save(); ctx.scale(ppu, ppu); ctx.translate(-BODY.left, BODY.half);
    const form = FISH_FORMS[L.pal.shape] || FISH_FORMS.koi, small = L.pal.shape === 'medaka' || L.pal.shape === 'guppy';
    const dark = L.kind === 'karasu', ink = dark ? 'rgba(200,210,205,' : 'rgba(40,52,46,';
    ctx.globalCompositeOperation = 'source-atop';
    const hg = ctx.createRadialGradient(25.5, -1.7, .5, 25.5, -1.7, 8); hg.addColorStop(0, 'rgba(255,247,221,.1)'); hg.addColorStop(1, 'rgba(255,247,221,0)');
    ctx.fillStyle = hg; ctx.fillRect(18, -9, 18, 18);
    ctx.lineCap = 'round';
    if (L.pal.shape === 'fantail') {
      // Ryukin's head wen: soft folds in the body's own colour, not a separate bright patch.
      const bodyC = hex(L.pal.base), spotC = hex(L.pal.spot);
      const wen = bodyC.map((c, i) => mix(c, spotC[i], .35));
      const hi = wen.map((c, i) => mix(c, [255, 210, 165][i], .2));
      const lo = wen.map((c, i) => mix(c, spotC[i], .35));
      const rgba = (v, a) => `rgba(${v.map(Math.round).join(',')},${a})`;
      const lobes = [[25.4, -2.6, 2.6, 2.5], [24.8, 0, 2.9, 2.8], [25.6, 2.8, 2.5, 2.4], [27.8, -1.6, 1.8, 1.6], [27.8, 1.7, 1.8, 1.6]];
      for (let i = 0; i < lobes.length; i++) {
        const [cx, cy, rx, ry] = lobes[i];
        const lobe = ctx.createRadialGradient(cx - .7, cy - .7, .2, cx, cy, Math.max(rx, ry));
        lobe.addColorStop(0, rgba(hi, .8)); lobe.addColorStop(.45, rgba(wen, .68)); lobe.addColorStop(1, rgba(lo, 0));
        ctx.fillStyle = lobe; ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, (i % 2 ? -.2 : .2), 0, TAU); ctx.fill();
      }
      ctx.strokeStyle = rgba(lo, .3); ctx.lineWidth = .24;
      ctx.beginPath(); ctx.moveTo(23.2, -2.6); ctx.quadraticCurveTo(25.6, -1.5, 27.6, -2.2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(23.2, 2.6); ctx.quadraticCurveTo(25.6, 1.5, 27.6, 2.2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(24.2, -3.8); ctx.quadraticCurveTo(26, 0, 24.2, 3.8); ctx.stroke();
    }
    for (const s of [-1, 1]) {
      const gx = form.gillX, w1 = halfWidth(gx, L.girth, L.pal.shape), w2 = halfWidth(gx - 2.4, L.girth, L.pal.shape);
      ctx.beginPath(); ctx.moveTo(gx + .2, s * w1 * .42); ctx.quadraticCurveTo(gx - .4, s * w1 * .85, gx - 2.4, s * w2 * .99);
      ctx.strokeStyle = ink + '.2)'; ctx.lineWidth = small ? .27 : .45; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(gx + .9, s * w1 * .48); ctx.quadraticCurveTo(gx + .3, s * w1 * .86, gx - 1.6, s * w2 * .95);
      ctx.strokeStyle = 'rgba(245,229,192,.2)'; ctx.lineWidth = small ? .2 : .3; ctx.stroke();
      ctx.beginPath(); ctx.ellipse(30.4, s * (small ? .9 : 2), small ? .23 : .42, small ? .16 : .26, s * .2, 0, TAU); ctx.fillStyle = ink + '.3)'; ctx.fill();
    }
    const lip = small ? .85 : 1.8;
    ctx.beginPath(); ctx.moveTo(33, -lip); ctx.quadraticCurveTo(32.4, 0, 33, lip);
    ctx.strokeStyle = ink + '.32)'; ctx.lineWidth = .38; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(33.5, -1.2); ctx.quadraticCurveTo(33.1, 0, 33.5, 1.2);
    ctx.strokeStyle = 'rgba(246,222,187,.36)'; ctx.lineWidth = .32; ctx.stroke();
    ctx.globalCompositeOperation = 'source-over';
    if (L.pal.shape === 'dragon') {
      // Arowana identifiers: an upturned lower jaw, paired barbels and long rear fins.
      const dragonInk = L.kind === 'dragon-silver' ? 'rgba(42,66,67,.62)' : 'rgba(55,40,29,.68)';
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(29.6, -1.2); ctx.quadraticCurveTo(32.6, -2.4, 34.2, -1.7); ctx.quadraticCurveTo(32.8, -.15, 30.1, .9);
      ctx.strokeStyle = dragonInk; ctx.lineWidth = .62; ctx.stroke();
      for (const s of [-1, 1]) {
        ctx.beginPath(); ctx.moveTo(32.4, s * 1.15); ctx.quadraticCurveTo(35.4, s * 2.1, 38.1, s * 3.65); ctx.quadraticCurveTo(39.1, s * 4.25, 39.8, s * 3.55);
        ctx.strokeStyle = L.kind === 'dragon-gold' ? 'rgba(86,55,22,.78)' : dragonInk; ctx.lineWidth = .48; ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-20.5, s * 7.2); ctx.quadraticCurveTo(-13, s * 11.3, -3, s * 8.2); ctx.quadraticCurveTo(-8, s * 6.7, -20.5, s * 5.8); ctx.closePath();
        ctx.fillStyle = `rgba(${L.kind === 'dragon-silver' ? '177,211,211' : L.kind === 'dragon-gold' ? '205,157,64' : '166,57,43'},.34)`; ctx.fill();
        ctx.strokeStyle = dragonInk; ctx.lineWidth = .24; ctx.stroke();
      }
    }
    for (const s of [-1, 1]) {
      if (!L.pal.species) {
        ctx.beginPath(); ctx.moveTo(32.5, s * 1.9); ctx.quadraticCurveTo(33.8, s * 2.4, 34.5, s * 3.1);
        ctx.strokeStyle = dark ? 'rgba(135,153,137,.45)' : 'rgba(210,189,148,.65)'; ctx.lineWidth = .3; ctx.stroke();
      }
      const ex = form.eyeX, er = form.eye, bigEye = L.pal.shape === 'comet';
      const ey = s * (halfWidth(ex, L.girth, L.pal.shape) - er * (bigEye ? .88 : .48));
      const ring = ctx.createRadialGradient(ex + .2 * er, ey - .1 * er, .05, ex, ey, er);
      ring.addColorStop(0, bigEye ? '#101b18' : '#182523'); ring.addColorStop(.46, '#101c1a'); ring.addColorStop(.6, L.kind === 'ogon' ? '#cead61' : dark ? '#8b9c7c' : '#b8a36a'); ring.addColorStop(.8, '#6c7457'); ring.addColorStop(1, 'rgba(51,65,50,.12)');
      ctx.beginPath(); ctx.ellipse(ex, ey, er, er * (bigEye ? 1 : .82), s * (bigEye ? .08 : .2), 0, TAU); ctx.fillStyle = ring; ctx.fill();
      ctx.beginPath(); ctx.moveTo(ex - er, ey - s * .15 * er); ctx.quadraticCurveTo(ex, ey - s * er, ex + er, ey - s * .1 * er);
      ctx.strokeStyle = ink + '.32)'; ctx.lineWidth = small ? .16 : .25; ctx.stroke();
      ctx.beginPath(); ctx.arc(ex + .24 * er, ey - .22 * er, .19 * er, 0, TAU); ctx.fillStyle = 'rgba(255,250,226,.85)'; ctx.fill();
      if (bigEye) { ctx.beginPath(); ctx.arc(ex - .3 * er, ey + .3 * er, .1 * er, 0, TAU); ctx.fillStyle = 'rgba(255,250,226,.55)'; ctx.fill(); }
    }
    ctx.restore();
    return c;
  }
  // Pectoral fin, pivot at the left middle; white so it can be tinted per palette.
  function finSprite(ppu = 4, motoguro = false, style = 'koi') {
    const c = canvas(21 * ppu, 14 * ppu), ctx = c.getContext('2d');
    ctx.scale(ppu, ppu); ctx.translate(1, 7);
    const path = new Path2D();
    if (style === 'round') {
      path.moveTo(0, -1.5); path.bezierCurveTo(4.5, -4.7, 12.6, -6.5, 18.2, -3.3); path.bezierCurveTo(20.2, -1.8, 19.4, 2.1, 15.4, 4.8); path.bezierCurveTo(10.2, 7.1, 4.4, 3.7, 0, 1.5);
    } else if (style === 'long') {
      path.moveTo(0, -1.1); path.bezierCurveTo(5, -2.9, 13.8, -3.7, 20, -1.4); path.bezierCurveTo(19.4, .2, 16.2, 3.3, 11.6, 4.1); path.bezierCurveTo(6.2, 4.2, 2.8, 2.2, 0, 1.1);
    } else if (style === 'small') {
      path.moveTo(0, -.9); path.bezierCurveTo(3.4, -2.5, 9.2, -3.2, 14.3, -1.7); path.bezierCurveTo(15.3, -.6, 14.1, 1.5, 10.8, 2.6); path.bezierCurveTo(6.1, 3.1, 2.7, 1.7, 0, .9);
    } else if (style === 'pointed') {
      path.moveTo(0, -1.1); path.bezierCurveTo(4.8, -2.6, 13.2, -2.4, 20, -0.4); path.bezierCurveTo(16.4, 1.9, 12.4, 3.2, 7.4, 2.6); path.bezierCurveTo(3.8, 2.1, 1.5, 1.4, 0, 1.1);
    } else if (style === 'dragon') {
      path.moveTo(0, -.9); path.bezierCurveTo(5.8, -3.5, 14.9, -4.2, 20.2, -2.2); path.bezierCurveTo(18.1, .7, 14.6, 3.5, 9.3, 4.2); path.bezierCurveTo(4.8, 3.6, 2, 1.5, 0, .9);
    } else {
      path.moveTo(0, -1.4); path.bezierCurveTo(5, -3.9, 13.3, -6.2, 17.9, -3.9); path.bezierCurveTo(19.8, -2.8, 18.3, 1, 15, 3.9); path.bezierCurveTo(11.4, 6.4, 5.2, 3.3, 0, 1.4);
    }
    path.closePath();
    const g = ctx.createLinearGradient(0, 0, 19, 0); g.addColorStop(0, 'rgba(255,255,255,.83)'); g.addColorStop(.5, 'rgba(255,255,255,.52)'); g.addColorStop(1, 'rgba(255,255,255,.23)');
    ctx.fillStyle = g; ctx.fill(path);
    ctx.save(); ctx.clip(path);
    if (motoguro) { const m = ctx.createLinearGradient(0, 0, 11, 0); m.addColorStop(0, 'rgba(24,32,31,.95)'); m.addColorStop(.55, 'rgba(24,32,31,.8)'); m.addColorStop(1, 'rgba(24,32,31,0)'); ctx.fillStyle = m; ctx.fillRect(0, -8, 12, 16); }
    ctx.globalCompositeOperation = 'destination-out';
    for (let k = 0; k < 11; k++) { const a = -.42 + k * .084 + .042; ctx.beginPath(); ctx.moveTo(.5, 0); ctx.quadraticCurveTo(9, Math.sin(a) * 6, Math.cos(a) * 20, Math.sin(a) * 15); ctx.strokeStyle = 'rgba(0,0,0,.13)'; ctx.lineWidth = .45; ctx.stroke(); }
    ctx.globalCompositeOperation = 'source-over';
    for (let k = 0; k < 12; k++) { const a = -.42 + k * .084; ctx.beginPath(); ctx.moveTo(.5, 0); ctx.quadraticCurveTo(9, Math.sin(a) * 6, Math.cos(a) * 20, Math.sin(a) * 15); ctx.strokeStyle = motoguro && k % 2 ? 'rgba(255,255,255,.19)' : 'rgba(255,255,255,.26)'; ctx.lineWidth = .2; ctx.stroke(); }
    ctx.restore();
    ctx.strokeStyle = 'rgba(255,255,255,.22)'; ctx.lineWidth = .3; ctx.stroke(path);
    return { canvas: c, ppu, px: 1 / 21, py: .5 };
  }

  // ---------- Turtle ----------
  const TURTLES = root.PondCore.TURTLE_SPECIES;
  // Five vertebral and four pleural shields per side, surrounded by marginal scutes.
  // Their sutures are narrow seams on one continuous shell, rather than separate raised tiles.
  const TURTLE_VERTEBRALS = [20.1, 12.4, 4.2, -4.3, -12.6, -20.1];
  const TURTLE_PLEURALS = [20, 9, -1.3, -11.2, -21];
  function turtleShellHalfWidth(x, variant) {
    const T = TURTLES[variant], u = x / 22;
    if (Math.abs(u) >= 1) return 0;
    return 17.6 * T.shellWidth * Math.pow(1 - u * u, .48) * (1 - (T.shellRear || 0) * u);
  }
  function shellSprite(v, ppu) {
    const T = TURTLES[v], W = 50, H = 42, c = canvas(W * ppu, H * ppu), ctx = c.getContext('2d');
    const img = ctx.createImageData(c.width, c.height), d = img.data, n = valueNoise(v * 31 + 5);
    const base = hex(T.shell), light = hex(T.light), seam = hex(T.seam), line = hex(T.line);
    for (let py = 0; py < c.height; py++) for (let px = 0; px < c.width; px++) {
      const x = (px + .5) / ppu - W / 2, y = (py + .5) / ppu - H / 2, ay = Math.abs(y), u = x / 22;
      const ry = 17.6 * T.shellWidth * (1 - (T.shellRear || 0) * u), theta = Math.atan2(y / ry, u);
      const rr = Math.hypot(u, y / ry), scallop = (T.serration || 0) * smooth(.05, -.75, u) * (.5 + .5 * Math.cos(theta * 24));
      const edge = (1 - rr) * Math.min(22, ry) - scallop;
      if (edge < -.6) continue;
      const cov = clamp01((edge + .5) * ppu), j = (py * c.width + px) * 4;
      const cw = ry * (.285 + .035 * Math.cos(x * .38)), marginal = rr > .865;
      const central = ay < cw, boundaries = central ? TURTLE_VERTEBRALS : TURTLE_PLEURALS;
      // The lateral shields are staggered relative to the vertebrals; seams gently angle toward the rim.
      const qx = x + (central ? (ay / cw) * .55 : (ay - cw) * .22);
      let index = 0; while (index < boundaries.length - 2 && qx < boundaries[index + 1]) index++;
      let transverse = Infinity;
      for (let k = 1; k < boundaries.length - 1; k++) transverse = Math.min(transverse, Math.abs(qx - boundaries[k]));
      const shieldSeam = Math.min(transverse, Math.abs(ay - cw));
      const marginalSeam = Math.abs(Math.sin(theta * 12 + .16)) * 2.7;
      const groove = marginal ? Math.min(marginalSeam, Math.abs(rr - .865) * ry) : shieldSeam;
      const suture = 1 - smooth(.06, .3, groove), lip = smooth(.28, .46, groove) * (1 - smooth(.46, .72, groove));
      const cx = (boundaries[index] + boundaries[index + 1]) * .5;
      const cy = central ? 0 : Math.sign(y) * ry * .59, sx = (boundaries[index] - boundaries[index + 1]) * .5;
      const scuteR = Math.pow(Math.pow(Math.abs((x - cx) / sx), 2.7) + Math.pow(Math.abs((y - cy) / (central ? cw : ry * .32)), 2.7), 1 / 2.7);
      const id = central ? index : index + (y > 0 ? 5 : 9), mottling = fbm(n, x * .18, y * .18, 3);
      const pigment = .12 + .1 * mottling + .025 * hash(id * 17 + v * 31);
      let c0 = mix(base[0], light[0], pigment), c1 = mix(base[1], light[1], pigment), c2 = mix(base[2], light[2], pigment);
      // Fine growth lines follow each shield. Slider markings are restrained yellow loops and rays.
      const growth = Math.pow(.5 + .5 * Math.cos(scuteR * 38 + n(x * .3, y * .3) * .9), 16) * .035;
      const patternR = scuteR + (n(x * .33, y * .33) - .5) * .06;
      const loop = T.pattern === 'slider' ? Math.exp(-(((patternR - .68) / .065) ** 2)) * .23 + Math.exp(-(((patternR - .88) / .04) ** 2)) * .11 : 0;
      const rays = T.pattern === 'slider' ? Math.pow(.5 + .5 * Math.sin(Math.atan2(y - cy, x - cx) * 5 + id), 16) * smooth(.25, .85, scuteR) * .17 : 0;
      const rimMark = marginal ? smooth(.35, .85, Math.sin(theta * 24 + .3)) * (T.pattern ? .27 : .06) : 0;
      const warmth = marginal ? rimMark : loop + rays + growth;
      c0 = mix(c0, line[0], warmth); c1 = mix(c1, line[1], warmth); c2 = mix(c2, line[2], warmth);
      const dome = Math.sqrt(Math.max(0, 1 - Math.min(1, rr * .96) ** 2));
      let lit = .79 + .21 * dome - y / ry * .07 - u * .035 - growth;
      // Raised longitudinal ridges, with a lit upper flank and a shadow on the opposite side.
      const along = smooth(-20, -15, x) * smooth(19, 14, x);
      if (T.keels) for (const ridge of [-ry * .49, 0, ry * .49]) {
        lit += Math.exp(-(((y - ridge + .36) / .38) ** 2)) * .16 * along;
        lit -= Math.exp(-(((y - ridge - .5) / .42) ** 2)) * .12 * along;
      }
      const grain = .96 + .065 * n(x * 1.3, y * 1.3);
      c0 *= lit * grain; c1 *= lit * grain; c2 *= lit * grain;
      c0 = mix(c0, seam[0], suture * .75); c1 = mix(c1, seam[1], suture * .75); c2 = mix(c2, seam[2], suture * .75);
      const highlight = lip * .055 + Math.exp(-(((x + 5) / 15) ** 2 + ((y + 4) / 9) ** 2)) * .025;
      d[j] = c0 + highlight * 156; d[j + 1] = c1 + highlight * 158; d[j + 2] = c2 + highlight * 133; d[j + 3] = cov * 255;
    }
    ctx.putImageData(img, 0, 0);
    return { canvas: c, ppu, px: .5, py: .5 };
  }
  function skinPaint(ctx, T, path, len, stripes) {
    ctx.fillStyle = T.skin; ctx.fill(path);
    ctx.save(); ctx.clip(path);
    for (let k = 0; k < stripes.length; k++) { ctx.beginPath(); ctx.moveTo(-2, stripes[k]); ctx.bezierCurveTo(len * .3, stripes[k] * 1.1, len * .7, stripes[k] * .88, len + 1, stripes[k] * .55); ctx.strokeStyle = T.stripe; ctx.globalAlpha = T.pattern === 'slider' ? .72 : .38; ctx.lineWidth = k % 2 ? .19 : .28; ctx.stroke(); }
    ctx.globalAlpha = 1;
    // Small, irregular skin scales remain subtle at pond size.
    ctx.fillStyle = 'rgba(32,56,36,.11)';
    for (let x = 2; x < len; x += 1.4) for (let y = -4; y <= 4; y += 1.3) { ctx.beginPath(); ctx.ellipse(x + hash(x * 7 + y) * .45, y, .24, .18, 0, 0, TAU); ctx.fill(); }
    const g = ctx.createLinearGradient(0, -6, 0, 6); g.addColorStop(0, 'rgba(20,24,20,.2)'); g.addColorStop(.35, 'rgba(227,222,195,.08)'); g.addColorStop(1, 'rgba(20,24,20,.25)');
    ctx.fillStyle = g; ctx.fillRect(-3, -8, len + 6, 16);
    ctx.restore();
    ctx.strokeStyle = 'rgba(33,53,34,.3)'; ctx.lineWidth = .28; ctx.stroke(path);
  }
  function turtleSprites(v, ppu = 4) {
    const T = TURTLES[v], parts = { shell: shellSprite(v, ppu) };
    // Head with neck, pivot at the neck root, snout toward +x.
    let c = canvas(19 * ppu, 12 * ppu), ctx = c.getContext('2d'); ctx.scale(ppu, ppu); ctx.translate(1, 6); ctx.scale(T.headLength, T.headWidth);
    let p = new Path2D(); p.moveTo(0, -2); p.bezierCurveTo(3, -2.15, 5.5, -3.6, 9.2, -3.6); p.bezierCurveTo(12, -3.65, 14.3, -2.65, 15.1, -1.15); p.quadraticCurveTo(15.8, 0, 15.1, 1.15); p.bezierCurveTo(14.3, 2.65, 12, 3.65, 9.2, 3.6); p.bezierCurveTo(5.5, 3.6, 3, 2.15, 0, 2); p.closePath();
    const headStripes = T.pattern === 'slider' ? [-2.7, -1.8, -.85, .85, 1.8, 2.7] : [];
    skinPaint(ctx, T, p, 16, headStripes);
    ctx.save(); ctx.clip(p);
    ctx.lineCap = 'round';
    for (const s of [-1, 1]) {
      if (T.id === 'yellow-throat') {
        // The throat is pale; seen from above only the cheek edges and postorbital stripe show it.
        ctx.beginPath(); ctx.moveTo(0, s * 1.7); ctx.bezierCurveTo(4, s * 2.1, 8, s * 3.3, 11.2, s * 2.65);
        ctx.strokeStyle = T.stripe; ctx.lineWidth = .8; ctx.stroke();
        ctx.beginPath(); ctx.moveTo(9, s * 3.5); ctx.quadraticCurveTo(13, s * 3.15, 15.3, s * 1.3);
        ctx.strokeStyle = '#c7c3a0'; ctx.lineWidth = .45; ctx.stroke();
      } else if (T.id === 'reeves') {
        ctx.strokeStyle = T.stripe; ctx.lineWidth = .32;
        for (const offset of [0, .75]) {
          ctx.beginPath(); ctx.moveTo(0, s * (1.25 + offset)); ctx.bezierCurveTo(3, s * (1.6 + offset), 5, s * (2 + offset), 7.4, s * (2.15 + offset)); ctx.stroke();
        }
        for (const [x,y] of [[8,2.6],[9.1,2.8],[7.8,3.1],[10.1,2.5]]) { ctx.beginPath(); ctx.ellipse(x,s*y,.42,.16,-s*.2,0,TAU);ctx.fillStyle=T.stripe;ctx.fill(); }
      }
      if (T.ear) {
        ctx.beginPath();
        if (T.id === 'yellow-belly') {
          // A broad upright postorbital bar is diagnostic for the yellow-bellied subspecies.
          ctx.moveTo(7.7,s*1.1);ctx.bezierCurveTo(8.8,s*1.15,9.6,s*2.1,9.7,s*3.35);ctx.lineTo(7.2,s*3.5);ctx.bezierCurveTo(7.6,s*2.5,7.3,s*1.8,7.7,s*1.1);
        } else {
          ctx.moveTo(3.7,s*2.15);ctx.bezierCurveTo(5.4,s*1.9,8.1,s*2.35,10.4,s*2.7);ctx.quadraticCurveTo(8.1,s*3.3,5,s*2.95);ctx.closePath();
        }
        ctx.fillStyle = T.ear;ctx.fill();
      }
      const ex = 12.15, ey = s * 2.55, eye = ctx.createRadialGradient(ex + .15, ey - .12, .03, ex, ey, .78);
      eye.addColorStop(0, '#111a16'); eye.addColorStop(.5, '#141b15'); eye.addColorStop(.65, T.id === 'yellow-throat' ? '#afa880' : '#a99d62'); eye.addColorStop(.9, '#5d6350'); eye.addColorStop(1, '#30382b');
      ctx.beginPath(); ctx.ellipse(ex, ey, .8, .65, s * .15, 0, TAU); ctx.fillStyle = eye; ctx.fill();
      ctx.beginPath();ctx.moveTo(ex-.65,ey);ctx.quadraticCurveTo(ex,ey-s*.74,ex+.7,ey);ctx.strokeStyle='#282f25';ctx.lineWidth=.18;ctx.stroke();
      ctx.beginPath(); ctx.arc(ex + .16, ey - .16, .13, 0, TAU); ctx.fillStyle = 'rgba(245,242,221,.82)'; ctx.fill();
      ctx.beginPath(); ctx.arc(14.95, s * .55, .13, 0, TAU); ctx.fillStyle = 'rgba(25,32,25,.7)'; ctx.fill();
      ctx.beginPath(); ctx.moveTo(15.1, s * 1.25); ctx.quadraticCurveTo(13.8, s * 2.1, 13.3, s * 1.9); ctx.strokeStyle = 'rgba(29,35,28,.5)'; ctx.lineWidth = .2; ctx.stroke();
    }
    ctx.restore();
    parts.head = { canvas: c, ppu, px: 1 / 19, py: .5 };
    // Legs point along +x from the shoulder pivot; claws at the tip.
    const leg = (len, wide, claws) => {
      const c2 = canvas((len + 3) * ppu, (wide + 5) * ppu), x2 = c2.getContext('2d'); x2.scale(ppu, ppu); x2.translate(1, (wide + 5) / 2);
      const q = new Path2D(); q.moveTo(0, -2.1); q.bezierCurveTo(len * .25, -2.5, len * .38, -.15, len * .55, -.65); q.bezierCurveTo(len * .69, -wide * .48, len * .89, -wide * .52, len + .25, -wide * .31);
      // A scalloped webbed paddle instead of a cylindrical leg.
      for (let k = 0; k < claws; k++) { const a = -Math.PI / 2 + k / (claws - 1) * Math.PI, b = a + Math.PI / (claws - 1) * .5; q.quadraticCurveTo(len + .45 + Math.cos(a) * .65, Math.sin(a) * wide * .4, len - .05 + Math.cos(b) * .65, Math.sin(b) * wide * .34); }
      q.bezierCurveTo(len * .85, wide * .54, len * .7, wide * .5, len * .58, 2.5); q.bezierCurveTo(len * .4, 2.7, len * .3, .95, 0, 2.1); q.closePath();
      skinPaint(x2, T, q, len, T.pattern === 'slider' ? [-2,-1,0,1,2] : T.id === 'reeves' ? [-1.1,1.1] : []);
      x2.lineCap = 'round';
      for (let k = 0; k < claws; k++) { const yy = (k - (claws - 1) / 2) * (wide * .68 / claws), tip = len + .55 - Math.abs(yy) * .12;
        x2.beginPath(); x2.moveTo(len * .65, yy * .3); x2.quadraticCurveTo(len * .85, yy * .8, tip, yy); x2.strokeStyle = 'rgba(43,65,38,.22)'; x2.lineWidth = .25; x2.stroke();
        x2.beginPath(); x2.moveTo(tip - .15, yy); x2.quadraticCurveTo(tip + .5, yy * 1.05, tip + 1.1, yy * 1.08); x2.strokeStyle = 'rgba(190,185,158,.9)'; x2.lineWidth = .25; x2.stroke(); }
      return { canvas: c2, ppu, px: 1 / (len + 3), py: .5 };
    };
    parts.front = leg(T.pattern ? 10.3 : 9.4, 6.3, 5); parts.back = leg(9.3, 7.6, 5);
    const tail = T.tailLength;
    c = canvas((tail + 2) * ppu, 5 * ppu); ctx = c.getContext('2d'); ctx.scale(ppu, ppu); ctx.translate(.5, 2.5);
    p = new Path2D(); p.moveTo(0, -1.35); p.quadraticCurveTo(tail*.6, -.8, tail, 0); p.quadraticCurveTo(tail*.6, .8, 0, 1.35); p.closePath();
    skinPaint(ctx, T, p, tail, T.pattern ? [-.55,.55] : []);
    parts.tail = { canvas: c, ppu, px: .5 / (tail + 2), py: .5 };
    return parts;
  }

  // ---------- Butterflies ----------
  // Right wing, body axis on the left edge, head up. Species: cabbage white, sulphur, swallowtail.
  const BUTTERFLIES = [
    { fill: ['#f7f4ea', '#efe9d8'], vein: 'rgba(120,120,105,.35)', dust: 'rgba(90,92,86,.55)' },
    { fill: ['#f6dc6c', '#f1c94c'], vein: 'rgba(150,110,40,.35)', dust: 'rgba(160,120,50,.45)' },
    { fill: ['#26292a', '#1b1d1e'], vein: 'rgba(0,0,0,.4)', dust: 'rgba(10,10,10,.5)', tail: true }
  ];
  function wingPaths(tail) {
    const fore = new Path2D(); fore.moveTo(0, -2.5); fore.bezierCurveTo(8, -12, 22, -23, 33, -22); fore.bezierCurveTo(36, -20, 34, -11, 30, -4); fore.bezierCurveTo(27, 0, 20, 2, 12, 2); fore.bezierCurveTo(6, 2, 2, 1, 0, .5); fore.closePath();
    const hind = new Path2D(); hind.moveTo(0, 0); hind.bezierCurveTo(8, -1, 20, -1, 25, 6);
    if (tail) { hind.bezierCurveTo(26, 12, 22, 18, 19, 21); hind.bezierCurveTo(18.5, 25, 19, 30, 17, 33); hind.bezierCurveTo(15.4, 30, 15.2, 26, 15.4, 23); hind.bezierCurveTo(11, 25, 5, 20, 2, 12); }
    else { hind.bezierCurveTo(29, 13, 23, 23, 15, 25); hind.bezierCurveTo(7, 25, 3, 18, 1.5, 11); }
    hind.closePath();
    return { fore, hind };
  }
  function butterflySprites(species, ppu = 3.2) {
    const B = BUTTERFLIES[species], c = canvas(38 * ppu, 58 * ppu), ctx = c.getContext('2d');
    ctx.scale(ppu, ppu); ctx.translate(.5, 24);
    const { fore, hind } = wingPaths(B.tail);
    const paint = (path, isFore) => {
      const g = ctx.createRadialGradient(0, 0, 1, 0, 0, 34); g.addColorStop(0, B.fill[1]); g.addColorStop(1, B.fill[0]);
      ctx.fillStyle = g; ctx.fill(path);
      ctx.save(); ctx.clip(path);
      if (species === 0 && isFore) { const a = ctx.createRadialGradient(34, -22, 0, 34, -22, 11); a.addColorStop(0, 'rgba(40,40,38,.95)'); a.addColorStop(.7, 'rgba(40,40,38,.85)'); a.addColorStop(1, 'rgba(40,40,38,0)'); ctx.fillStyle = a; ctx.fillRect(18, -30, 22, 22); ctx.beginPath(); ctx.arc(20, -8, 2.4, 0, TAU); ctx.fillStyle = 'rgba(45,45,42,.85)'; ctx.fill(); }
      if (species === 0 && !isFore) { ctx.beginPath(); ctx.arc(18, 1, 1.6, 0, TAU); ctx.fillStyle = 'rgba(60,60,55,.5)'; ctx.fill(); }
      if (species === 1) { ctx.lineWidth = 2.2; ctx.strokeStyle = 'rgba(92,62,28,.55)'; ctx.stroke(path); if (isFore) { ctx.beginPath(); ctx.arc(17, -9, 1.3, 0, TAU); ctx.fillStyle = 'rgba(80,50,20,.8)'; ctx.fill(); } else { ctx.beginPath(); ctx.arc(13, 9, 1.6, 0, TAU); ctx.fillStyle = 'rgba(232,130,40,.85)'; ctx.fill(); } }
      if (species === 2) {
        ctx.fillStyle = 'rgba(240,234,212,.92)';
        if (isFore) for (let k = 0; k < 6; k++) { ctx.beginPath(); ctx.ellipse(27 - k * .6, -17 + k * 3.2, 1.3, .9, .4, 0, TAU); ctx.fill(); }
        else { for (let k = 0; k < 5; k++) { ctx.beginPath(); ctx.ellipse(6 + k * 3.3, 6 + k * .9, 1.9, 3.2, -.5, 0, TAU); ctx.fill(); } ctx.fillStyle = 'rgba(196,72,50,.9)'; for (let k = 0; k < 3; k++) { ctx.beginPath(); ctx.arc(11 + k * 3.6, 18.5 - k * 3, 1.05, 0, TAU); ctx.fill(); } ctx.fillStyle = 'rgba(120,160,190,.55)'; ctx.beginPath(); ctx.arc(20.5, 12, 1.2, 0, TAU); ctx.fill(); }
      }
      // Veins radiate from the wing root.
      ctx.strokeStyle = B.vein; ctx.lineWidth = .32;
      const vs = isFore ? [[-.95, 34], [-.75, 36], [-.55, 34], [-.35, 31], [-.15, 28], [.05, 22]] : [[.05, 26], [.35, 27], [.7, 27], [1.05, 26], [1.35, 22]];
      for (const [a, l] of vs) { ctx.beginPath(); ctx.moveTo(1, isFore ? -.5 : 1); ctx.quadraticCurveTo(Math.cos(a) * l * .5, Math.sin(a) * l * .5 + (isFore ? -1 : 1), Math.cos(a) * l, Math.sin(a) * l); ctx.stroke(); }
      const dust = ctx.createRadialGradient(0, 0, 0, 0, 0, 9); dust.addColorStop(0, B.dust); dust.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = dust; ctx.fillRect(-1, -12, 14, 24);
      ctx.restore();
      ctx.strokeStyle = species === 2 ? 'rgba(10,10,10,.6)' : 'rgba(80,72,60,.35)'; ctx.lineWidth = .35; ctx.stroke(path);
    };
    paint(hind, false); paint(fore, true);
    const wing = { canvas: c, ppu, px: .5 / 38, py: 24 / 58 };
    const b = canvas(10 * ppu, 30 * ppu), x = b.getContext('2d'); x.scale(ppu, ppu); x.translate(5, 11);
    x.strokeStyle = species === 2 ? '#2a2a28' : '#4b4a40'; x.lineWidth = .35; x.lineCap = 'round';
    for (const s of [-1, 1]) { x.beginPath(); x.moveTo(s * .4, -4.4); x.quadraticCurveTo(s * 1.6, -8, s * 3.2, -10.2); x.stroke(); x.beginPath(); x.arc(s * 3.3, -10.3, .5, 0, TAU); x.fillStyle = x.strokeStyle; x.fill(); }
    const bodyG = x.createLinearGradient(-1.5, 0, 1.5, 0); bodyG.addColorStop(0, '#2e2c26'); bodyG.addColorStop(.5, species === 1 ? '#8a7a4a' : '#5a574c'); bodyG.addColorStop(1, '#2e2c26');
    x.fillStyle = bodyG;
    x.beginPath(); x.ellipse(0, -3.6, 1.2, 1.1, 0, 0, TAU); x.fill();
    x.beginPath(); x.ellipse(0, .2, 1.55, 3, 0, 0, TAU); x.fill();
    x.beginPath(); x.moveTo(-1.1, 2.4); x.quadraticCurveTo(-1.2, 10, 0, 15.5); x.quadraticCurveTo(1.2, 10, 1.1, 2.4); x.closePath(); x.fill();
    x.strokeStyle = 'rgba(230,220,190,.25)'; x.lineWidth = .2; for (let k = 0; k < 5; k++) { x.beginPath(); x.moveTo(-1, 4 + k * 2.2); x.lineTo(1, 4 + k * 2.2); x.stroke(); }
    return { wing, body: { canvas: b, ppu, px: .5, py: 11 / 30 } };
  }

  // ---------- Dragonflies ----------
  // Body with the head up, pivot at the wing roots; one wing shape reused four times, root on the left.
  const DRAGONFLIES = [
    { thorax: ['#b8412c', '#8e2c1e'], abdomen: ['#d24b2f', '#9b2f1c'], eye: '#7a2418', vein: 'rgba(110,60,35,.55)', tint: 'rgba(222,150,80,.5)' },
    { thorax: ['#5c8a3a', '#34552a'], abdomen: ['#3f8fb0', '#23566e'], eye: '#2f6f5a', vein: 'rgba(40,60,70,.55)', tint: 'rgba(170,200,180,.4)' }
  ];
  function dragonflySprites(species, ppu = 4) {
    const D = DRAGONFLIES[species], b = canvas(10 * ppu, 40 * ppu), x = b.getContext('2d');
    x.scale(ppu, ppu); x.translate(5, 9);
    const grad = (c, x0, x1) => { const g = x.createLinearGradient(x0, 0, x1, 0); g.addColorStop(0, c[1]); g.addColorStop(.5, c[0]); g.addColorStop(1, c[1]); return g; };
    x.fillStyle = grad(D.abdomen, -1.1, 1.1);
    x.beginPath(); x.moveTo(-1, 2); x.bezierCurveTo(-1.1, 12, -.8, 22, -.45, 29); x.lineTo(.45, 29); x.bezierCurveTo(.8, 22, 1.1, 12, 1, 2); x.closePath(); x.fill();
    x.strokeStyle = 'rgba(30,15,10,.45)'; x.lineWidth = .22; for (let k = 0; k < 9; k++) { const yy = 4 + k * 2.8, hw = 1 - k * .06; x.beginPath(); x.moveTo(-hw, yy); x.lineTo(hw, yy); x.stroke(); }
    x.fillStyle = grad(D.thorax, -2, 2); x.beginPath(); x.ellipse(0, 0, 2, 3.2, 0, 0, TAU); x.fill();
    x.strokeStyle = 'rgba(255,240,200,.25)'; x.lineWidth = .3; x.beginPath(); x.moveTo(-.9, -2.2); x.lineTo(-.6, 2.2); x.moveTo(.9, -2.2); x.lineTo(.6, 2.2); x.stroke();
    for (const s of [-1, 1]) { const e = x.createRadialGradient(s * 1.3, -4.3, .2, s * 1.2, -4.2, 2); e.addColorStop(0, '#fff'); e.addColorStop(.2, D.eye); e.addColorStop(1, 'rgba(20,20,20,.9)'); x.fillStyle = e; x.beginPath(); x.ellipse(s * 1.2, -4.2, 1.6, 1.7, 0, 0, TAU); x.fill(); }
    const w = canvas(18 * ppu, 5 * ppu), y = w.getContext('2d'); y.scale(ppu, ppu); y.translate(.5, 2.5);
    const p = new Path2D(); p.moveTo(0, -.5); p.bezierCurveTo(4, -2, 13, -2.1, 16.6, -.9); p.quadraticCurveTo(17.4, 0, 16.4, .8); p.bezierCurveTo(12, 1.9, 4, 1.6, 0, .6); p.closePath();
    const g = y.createLinearGradient(0, 0, 17, 0); g.addColorStop(0, D.tint); g.addColorStop(.35, 'rgba(236,242,246,.42)'); g.addColorStop(1, 'rgba(236,242,246,.34)');
    y.fillStyle = g; y.fill(p); y.save(); y.clip(p); y.strokeStyle = D.vein; y.lineWidth = .12;
    for (let k = -2; k <= 2; k++) { y.beginPath(); y.moveTo(0, k * .15); y.quadraticCurveTo(8, k * .55, 17, k * .35); y.stroke(); }
    for (let k = 1; k < 34; k++) { y.beginPath(); y.moveTo(k * .5, -2); y.lineTo(k * .5 + .2, 2); y.stroke(); }
    y.fillStyle = 'rgba(40,30,25,.8)'; y.fillRect(14.4, -1.05, 1.3, .6); y.restore();
    y.strokeStyle = 'rgba(70,70,70,.55)'; y.lineWidth = .18; y.stroke(p);
    y.beginPath(); y.moveTo(.5, -.6); y.bezierCurveTo(4, -1.8, 12, -1.9, 16.3, -.8); y.strokeStyle = 'rgba(255,255,255,.55)'; y.lineWidth = .25; y.stroke();
    return { body: { canvas: b, ppu, px: .5, py: 9 / 40 }, wing: { canvas: w, ppu, px: .5 / 18, py: .5 } };
  }

  // ---------- Props ----------
  // ---------- Crabs ----------
  // Small freshwater crabs seen from above, in parts so legs and claws can move: a stream crab (溪蟹) in red-brown
  // and an olive marsh crab. Units: the carapace is 12 wide (across) × 9.5 long; front (eyes, claws) points to +x.
  const CRABS = [
    { shell: '#7a3620', light: '#b4643c', groove: '#4a1c10', claw: '#b3502c', tip: '#ecd2a8', leg: '#8c4428', eye: '#1b1310' },
    { shell: '#57542f', light: '#8a8350', groove: '#2e2c16', claw: '#9b5a34', tip: '#e2cfa0', leg: '#5f5a33', eye: '#15140d' }
  ];
  function crabSprites(v, ppu = 6) {
    const C = CRABS[v], out = {};
    // Carapace: a broad rounded trapezoid, wider at the front, with the H-shaped groove, granules and stalked eyes.
    { const c = canvas(12 * ppu, 14 * ppu), x = c.getContext('2d'); x.scale(ppu, ppu); x.translate(6, 7);
      const p = new Path2D(); p.moveTo(4.9, -5.6); p.bezierCurveTo(5.6, -3, 5.4, 3, 4.9, 5.6); p.bezierCurveTo(2.4, 6.4, -2.6, 5.6, -4.4, 3.4); p.bezierCurveTo(-5.4, 1.4, -5.4, -1.4, -4.4, -3.4); p.bezierCurveTo(-2.6, -5.6, 2.4, -6.4, 4.9, -5.6); p.closePath();
      const g = x.createRadialGradient(1, -1, .5, 0, 0, 6.6); g.addColorStop(0, C.light); g.addColorStop(.55, C.shell); g.addColorStop(1, C.groove);
      x.fillStyle = g; x.fill(p);
      x.save(); x.clip(p);
      const n = valueNoise(v * 31 + 5);
      for (let i = 0; i < 60; i++) { const a = n(i * .7, 1.3) * TAU, r = Math.sqrt(n(3.1, i * .9)) * 5.2; x.beginPath(); x.arc(Math.cos(a) * r * .9, Math.sin(a) * r, .22 + n(i, 7) * .2, 0, TAU); x.fillStyle = n(i, 2) > .5 ? 'rgba(255,230,190,.16)' : 'rgba(30,10,4,.18)'; x.fill(); }
      x.strokeStyle = C.groove; x.globalAlpha = .55; x.lineWidth = .32;
      x.beginPath(); x.moveTo(-.4, -2.6); x.quadraticCurveTo(.4, 0, -.4, 2.6); x.moveTo(1.8, -2.2); x.quadraticCurveTo(.2, -1.4, -1.8, -2.2); x.moveTo(1.8, 2.2); x.quadraticCurveTo(.2, 1.4, -1.8, 2.2); x.stroke();
      x.globalAlpha = 1; x.restore();
      x.strokeStyle = 'rgba(20,8,4,.5)'; x.lineWidth = .28; x.stroke(p);
      for (const s of [-1, 1]) { x.beginPath(); x.ellipse(5.4, s * 2.2, .8, .6, 0, 0, TAU); x.fillStyle = C.eye; x.fill(); x.beginPath(); x.arc(5.6, s * 2.2 - .2, .2, 0, TAU); x.fillStyle = 'rgba(255,255,255,.7)'; x.fill(); }
      out.body = { canvas: c, ppu, px: .5, py: .5 }; }
    // Walking leg: a stout upper segment out from the body, then a knee bending back toward the tail
    // and a dark pointed tip; the pivot is the root. In sprite space +y is toward the crab's rear on either side.
    { const c = canvas(9 * ppu, 5 * ppu), x = c.getContext('2d'); x.scale(ppu, ppu); x.translate(0, 1.4); x.lineCap = 'round'; x.lineJoin = 'round';
      x.strokeStyle = C.leg; x.lineWidth = 1.25; x.beginPath(); x.moveTo(.3, 0); x.lineTo(4.4, -.25); x.stroke();
      x.lineWidth = .9; x.beginPath(); x.moveTo(4.4, -.25); x.lineTo(7, 1.7); x.stroke();
      x.strokeStyle = C.groove; x.lineWidth = .55; x.beginPath(); x.moveTo(6.6, 1.4); x.lineTo(8.1, 3); x.stroke();
      x.fillStyle = C.light; x.beginPath(); x.arc(4.4, -.25, .5, 0, TAU); x.fill();
      x.strokeStyle = 'rgba(255,230,190,.25)'; x.lineWidth = .3; x.beginPath(); x.moveTo(.6, -.4); x.lineTo(4, -.6); x.stroke();
      out.leg = { canvas: c, ppu, px: 0, py: 1.4 / 5 }; }
    // Claw: a short arm and a heavy pincer, pale at the finger tips; drawn for the right side, mirrored for the left.
    { const c = canvas(9 * ppu, 6 * ppu), x = c.getContext('2d'); x.scale(ppu, ppu); x.translate(.2, 3);
      x.strokeStyle = C.claw; x.lineCap = 'round'; x.lineWidth = 1.1; x.beginPath(); x.moveTo(0, 0); x.lineTo(3, .4); x.stroke();
      const palm = x.createLinearGradient(3, -1.6, 3, 2.4); palm.addColorStop(0, C.light); palm.addColorStop(1, C.claw);
      x.fillStyle = palm; x.beginPath(); x.ellipse(4.6, .5, 2, 1.55, -.15, 0, TAU); x.fill();
      x.fillStyle = C.tip;
      x.beginPath(); x.moveTo(6, -.5); x.quadraticCurveTo(8.4, -1.2, 8.6, .2); x.quadraticCurveTo(7.6, -.1, 6.2, .3); x.closePath(); x.fill();
      x.beginPath(); x.moveTo(6, 1.2); x.quadraticCurveTo(8, 2.1, 8.3, .9); x.quadraticCurveTo(7.3, 1, 6.1, .6); x.closePath(); x.fill();
      x.strokeStyle = 'rgba(30,10,4,.35)'; x.lineWidth = .22; x.beginPath(); x.ellipse(4.6, .5, 2, 1.55, -.15, 0, TAU); x.stroke();
      out.claw = { canvas: c, ppu, px: .02, py: .5 }; }
    return out;
  }

  // ---------- Frogs ----------
  // Painted in the same language as the koi: a rounded body shaded as a cylinder, a broad
  // satin sheen slightly off the spine, procedural mottling and fine skin grain, translucent
  // soft edges and a wet highlight on the eyes. Parts stay separate so the legs can paddle
  // and the throat can swell. The face points to +x; the body spans about 31 × 17 units.
  const FROGS = [
    { back: '#5E8441', light: '#9CBC64', dark: '#2E4A2B', spot: '#3B5C31', fold: '#D9DEA4', belly: '#DED6A8', eye: '#D9B45C', pupil: '#1B2415', web: '#94AC66', sac: '#E7DDA4' },
    { back: '#727B40', light: '#ADB46B', dark: '#3B4527', spot: '#4D5A31', fold: '#D2D29A', belly: '#D4CB96', eye: '#CBA64A', pupil: '#20241A', web: '#9EA767', sac: '#DED19A' }
  ];
  function frogSprites(v, ppu = 4) {
    const F = FROGS[v], out = {}, n = valueNoise(911 + v * 37);
    // Cylindrical shading from the spine out to the flanks, like the koi's albedo layer.
    const bodyLight = (x, h) => {
      const g = x.createLinearGradient(0, -h, 0, h);
      g.addColorStop(0, F.dark); g.addColorStop(.22, F.back); g.addColorStop(.5, F.light); g.addColorStop(.78, F.back); g.addColorStop(1, F.dark);
      return g;
    };
    // Soft irregular pigment plus fine skin grain, driven by the same noise as the koi.
    const mottle = (x, w, h, count) => {
      for (let i = 0; i < count; i++) {
        const px = (hash(i * 3.17 + v * 11) - .5) * w * 2, py = (hash(i * 7.31 + v * 23) - .5) * h * 2;
        const q = fbm(n, px * .22, py * .26, 3);
        x.fillStyle = q > .53 ? 'rgba(28,54,30,.15)' : 'rgba(226,232,166,.09)';
        x.beginPath(); x.ellipse(px, py, .45 + q * 1.05, .35 + q * .7, px * .09, 0, TAU); x.fill();
      }
      x.fillStyle = 'rgba(30,52,32,.1)';
      for (let gx = -w; gx < w; gx += 1.2) for (let gy = -h; gy < h; gy += 1.2) {
        x.beginPath(); x.ellipse(gx + hash(gx * 7 + gy) * .4, gy, .22, .15, 0, 0, TAU); x.fill();
      }
    };
    // A wide, off-centre satin sheen and dark flanks: the koi's shade + spec pass.
    const satin = (x, w, h) => {
      const g = x.createLinearGradient(0, -h, 0, h);
      g.addColorStop(0, 'rgba(8,28,16,.16)'); g.addColorStop(.28, 'rgba(255,248,208,.1)');
      g.addColorStop(.55, 'rgba(255,248,208,.03)'); g.addColorStop(1, 'rgba(8,28,16,.2)');
      x.fillStyle = g; x.fillRect(-w, -h, w * 2, h * 2);
    };
    // Body: blunt snout, broad shoulder, narrow waist and the two hip bulges.
    {
      const c = canvas(36 * ppu, 26 * ppu), x = c.getContext('2d');
      x.scale(ppu, ppu); x.translate(18, 13);
      const p = new Path2D();
      p.moveTo(15.4, 0);
      p.bezierCurveTo(15.4, -3.8, 13.2, -6.6, 9.2, -7.5);
      p.bezierCurveTo(6, -8.2, 2, -8.7, -2.5, -8.4);
      p.bezierCurveTo(-8.5, -8, -13.4, -6.2, -15, -3.1);
      p.bezierCurveTo(-16.4, -1.2, -16.4, 1.2, -15, 3.1);
      p.bezierCurveTo(-13.4, 6.2, -8.5, 8, -2.5, 8.4);
      p.bezierCurveTo(2, 8.7, 6, 8.2, 9.2, 7.5);
      p.bezierCurveTo(13.2, 6.6, 15.4, 3.8, 15.4, 0);
      p.closePath();
      x.fillStyle = bodyLight(x, 9); x.fill(p);
      x.save(); x.clip(p);
      mottle(x, 16, 8.5, 120);
      for (const [mx, my, mr] of [[-7, -2.4, 2.1], [-1.5, 3.1, 1.7], [3, -3.4, 1.4], [-11, 1.4, 1.5], [6, 1.8, 1.1]]) {
        x.beginPath(); x.ellipse(mx, my, mr * 1.35, mr, -.3, 0, TAU);
        x.fillStyle = 'rgba(38,64,36,.15)'; x.fill();
      }
      // Dorsolateral folds from behind the eyes to the hips, a pale ridge with a dark seam.
      for (const s of [-1, 1]) {
        x.beginPath(); x.moveTo(8, s * 5.4); x.bezierCurveTo(2, s * 6.6, -6, s * 6.2, -13.5, s * 3.4);
        x.strokeStyle = F.fold; x.globalAlpha = .24; x.lineWidth = .6; x.stroke();
        x.beginPath(); x.moveTo(8, s * 5.9); x.bezierCurveTo(2, s * 7.1, -6, s * 6.8, -13.5, s * 3.9);
        x.strokeStyle = 'rgba(30,55,30,.22)'; x.globalAlpha = 1; x.lineWidth = .35; x.stroke();
      }
      satin(x, 17, 9);
      x.restore();
      x.strokeStyle = 'rgba(28,50,28,.5)'; x.lineWidth = .4; x.stroke(p);
      for (const s of [-1, 1]) {
        const ex = 8.6, ey = s * 5.9;
        x.beginPath(); x.ellipse(3.4, s * 6.7, 1.5, 1.35, 0, 0, TAU);
        x.fillStyle = 'rgba(42,66,38,.5)'; x.fill();
        x.strokeStyle = 'rgba(200,210,150,.24)'; x.lineWidth = .2; x.stroke();
        const eg = x.createRadialGradient(ex + .4, ey - .5, .3, ex, ey, 3.1);
        eg.addColorStop(0, '#f4e6a6'); eg.addColorStop(.35, F.eye); eg.addColorStop(1, '#6b6a2d');
        x.beginPath(); x.ellipse(ex, ey, 2.7, 2.4, s * .12, 0, TAU); x.fillStyle = eg; x.fill();
        x.strokeStyle = 'rgba(30,48,26,.65)'; x.lineWidth = .32; x.stroke();
        x.beginPath(); x.ellipse(ex + .35, ey, 1.5, .65, s * .1, 0, TAU); x.fillStyle = F.pupil; x.fill();
        x.beginPath(); x.arc(ex + 1.1, ey - 1, .38, 0, TAU); x.fillStyle = 'rgba(255,253,230,.9)'; x.fill();
        x.beginPath(); x.ellipse(13.3, s * 1.8, .42, .3, 0, 0, TAU); x.fillStyle = 'rgba(28,46,28,.6)'; x.fill();
      }
      x.beginPath(); x.moveTo(13.6, -3.5); x.quadraticCurveTo(16.2, 0, 13.6, 3.5);
      x.strokeStyle = 'rgba(36,55,32,.5)'; x.lineWidth = .35; x.stroke();
      out.body = { canvas: c, ppu, px: .5, py: .5 };
    }
    // Folded hind leg with a webbed foot: cylindrical shading and the same fine skin grain.
    {
      const c = canvas(21 * ppu, 12 * ppu), x = c.getContext('2d');
      x.scale(ppu, ppu); x.translate(1.2, 6); x.lineJoin = 'round';
      const thigh = new Path2D();
      thigh.moveTo(0, -2.5);
      thigh.bezierCurveTo(3.5, -4.6, 7.5, -4.4, 9.6, -2.6);
      thigh.bezierCurveTo(11.6, -1, 10.8, 1.2, 11.6, 2.4);
      thigh.bezierCurveTo(8, 4.6, 3.5, 4.2, 0, 2.5);
      thigh.closePath();
      x.fillStyle = bodyLight(x, 4.6); x.fill(thigh);
      x.save(); x.clip(thigh); mottle(x, 10, 4.2, 28); satin(x, 11, 5); x.restore();
      x.strokeStyle = 'rgba(28,48,28,.48)'; x.lineWidth = .3; x.stroke(thigh);
      const foot = new Path2D();
      foot.moveTo(10.4, 1.2);
      foot.quadraticCurveTo(14, -3.6, 19.2, -3.2);
      foot.quadraticCurveTo(17, -1.4, 18.6, -.7);
      foot.quadraticCurveTo(16.6, .5, 19.6, 1.4);
      foot.quadraticCurveTo(17, 2.4, 18, 4.1);
      foot.quadraticCurveTo(14.2, 4.2, 10.4, 3.1);
      foot.closePath();
      const fg = x.createLinearGradient(10, -3, 20, 4);
      fg.addColorStop(0, F.back); fg.addColorStop(1, F.web);
      x.fillStyle = fg; x.fill(foot);
      x.strokeStyle = 'rgba(35,58,32,.5)'; x.lineWidth = .28; x.stroke(foot);
      for (const [tx, ty] of [[19.2, -3.2], [18.6, -.7], [19.6, 1.4], [18, 4.1]]) {
        x.beginPath(); x.moveTo(11, 2); x.quadraticCurveTo(15, (2 + ty) / 2, tx, ty);
        x.strokeStyle = 'rgba(228,226,166,.45)'; x.lineWidth = .3; x.stroke();
      }
      out.hind = { canvas: c, ppu, px: 1.2 / 21, py: .5 };
    }
    // Short forearm with four separate toes resting on the water or the stone.
    {
      const c = canvas(13 * ppu, 8 * ppu), x = c.getContext('2d');
      x.scale(ppu, ppu); x.translate(1, 4); x.lineCap = 'round';
      x.strokeStyle = F.back; x.lineWidth = 2.6;
      x.beginPath(); x.moveTo(0, 0); x.quadraticCurveTo(4, -1, 7.3, .5); x.stroke();
      x.strokeStyle = 'rgba(226,230,160,.32)'; x.lineWidth = .55;
      x.beginPath(); x.moveTo(.4, -.8); x.quadraticCurveTo(4, -1.7, 7, -.2); x.stroke();
      for (const [tx, ty] of [[11.4, -2.5], [11.8, -.7], [11.4, 1.3], [10.2, 2.8]]) {
        x.beginPath(); x.moveTo(7, .4); x.quadraticCurveTo(9.4, ty * .8, tx, ty);
        x.strokeStyle = F.back; x.lineWidth = .8; x.stroke();
        x.beginPath(); x.arc(tx, ty, .42, 0, TAU); x.fillStyle = F.web; x.fill();
      }
      out.front = { canvas: c, ppu, px: 1 / 13, py: .5 };
    }
    // Vocal sac: a soft translucent bulge that fades out rather than ending in a hard edge.
    {
      const c = canvas(20 * ppu, 18 * ppu), x = c.getContext('2d');
      x.scale(ppu, ppu); x.translate(6, 9);
      const g = x.createRadialGradient(2, -1, .8, 4, 0, 8.4);
      g.addColorStop(0, F.sac); g.addColorStop(.6, F.belly); g.addColorStop(1, 'rgba(74,98,55,0)');
      x.beginPath(); x.ellipse(4, 0, 7.7, 8, 0, 0, TAU); x.fillStyle = g; x.fill();
      x.beginPath(); x.ellipse(2, -3.4, 3.2, 1.4, -.3, 0, TAU); x.fillStyle = 'rgba(255,250,215,.2)'; x.fill();
      out.throat = { canvas: c, ppu, px: 6 / 20, py: .5 };
    }
    return out;
  }

  function pelletSprite() {
    const c = canvas(28, 28), ctx = c.getContext('2d'), g = ctx.createRadialGradient(11, 10, 1, 14, 14, 11);
    g.addColorStop(0, '#e2c27c'); g.addColorStop(.35, '#b88645'); g.addColorStop(.85, '#7c5226'); g.addColorStop(1, 'rgba(90,60,30,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(14, 14, 11, 0, TAU); ctx.fill();
    ctx.fillStyle = 'rgba(255,248,220,.75)'; ctx.beginPath(); ctx.ellipse(10.5, 9.5, 2.6, 1.8, -.6, 0, TAU); ctx.fill();
    return { canvas: c, ppu: 4, px: .5, py: .5 };
  }
  function dotSprite() {
    const c = canvas(48, 48), ctx = c.getContext('2d'), g = ctx.createRadialGradient(24, 24, 0, 24, 24, 23);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(.25, 'rgba(255,255,255,.75)'); g.addColorStop(.6, 'rgba(255,255,255,.18)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 48, 48);
    return { canvas: c, ppu: 4, px: .5, py: .5 };
  }
  function flakeSprite() {
    const c = canvas(32, 32), ctx = c.getContext('2d'), g = ctx.createRadialGradient(15, 15, 0, 16, 16, 15);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(.45, 'rgba(250,252,255,.92)'); g.addColorStop(.8, 'rgba(240,246,255,.35)'); g.addColorStop(1, 'rgba(240,246,255,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 32, 32);
    return { canvas: c, ppu: 4, px: .5, py: .5 };
  }
  // A splash ring: a bright rim with a soft halo, for raindrops landing on leaves and water.
  function ringSprite() {
    const c = canvas(64, 64), ctx = c.getContext('2d');
    ctx.strokeStyle = 'rgba(255,255,255,.3)'; ctx.lineWidth = 7; ctx.beginPath(); ctx.arc(32, 32, 24, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,.95)'; ctx.lineWidth = 2.4; ctx.beginPath(); ctx.arc(32, 32, 24, 0, Math.PI * 2); ctx.stroke();
    return { canvas: c, ppu: 4, px: .5, py: .5 };
  }
  function streakSprite() {
    const c = canvas(10, 90), ctx = c.getContext('2d'), g = ctx.createLinearGradient(0, 0, 0, 90);
    g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(.75, 'rgba(255,255,255,.55)'); g.addColorStop(1, 'rgba(255,255,255,.9)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(4.4, 0); ctx.lineTo(5.6, 0); ctx.lineTo(6.4, 89); ctx.lineTo(3.6, 89); ctx.closePath(); ctx.fill();
    return { canvas: c, ppu: 1, px: .5, py: 1 };
  }
  function petalSprite(ppu = 4) {
    const c = canvas(20 * ppu, 10 * ppu), ctx = c.getContext('2d'); ctx.scale(ppu, ppu); ctx.translate(1, 5);
    const p = new Path2D(); p.moveTo(0, 0); p.bezierCurveTo(3, -4.2, 12, -4.6, 18, 0); p.bezierCurveTo(12, 4.6, 3, 4.2, 0, 0); p.closePath();
    const g = ctx.createLinearGradient(0, 0, 18, 0); g.addColorStop(0, '#f6efe8'); g.addColorStop(.55, '#f1cfd6'); g.addColorStop(1, '#e493a8');
    ctx.fillStyle = g; ctx.fill(p);
    ctx.save(); ctx.clip(p); ctx.strokeStyle = 'rgba(205,120,145,.35)'; ctx.lineWidth = .2;
    for (let k = -3; k <= 3; k++) { ctx.beginPath(); ctx.moveTo(.5, 0); ctx.quadraticCurveTo(9, k * 1.1, 18, k * .3); ctx.stroke(); }
    const s = ctx.createLinearGradient(0, -4, 0, 4); s.addColorStop(0, 'rgba(255,255,255,.35)'); s.addColorStop(.5, 'rgba(255,255,255,0)'); s.addColorStop(1, 'rgba(120,60,80,.15)');
    ctx.fillStyle = s; ctx.fillRect(0, -5, 19, 10); ctx.restore();
    return { canvas: c, ppu, px: .5, py: .5 };
  }
  // Lotus plants are painted once and shared by every season, like the other pond sprites.
  // Sparse translucent beads are part of the cached painting, so they ride its
  // leaf mesh and receive the same daylight, cloud shade and night colour.
  function lotusDew(ctx, cx, cy, rx, ry, dry = false, petals = false) {
    const beads = petals ? [[-.29,-.11,.034],[.26,.15,.025]] : [[-.32,-.25,.062],[.34,.18,.052],[-.10,.43,.028],[.10,-.40,.023]];
    ctx.save(); ctx.globalCompositeOperation = 'source-atop'; ctx.globalAlpha = dry ? .5 : .9;
    for (const [dx, dy, size] of dry ? beads.slice(0, 2) : beads) {
      const x = cx + dx * rx, y = cy + dy * ry, r = size * rx, h = r * .85;
      // Contact shade and a clear green centre keep the bead from reading as a white dot.
      ctx.fillStyle = 'rgba(6,37,34,.27)'; ctx.beginPath(); ctx.ellipse(x + r * .18, y + h * .35, r * 1.07, h, 0, 0, TAU); ctx.fill();
      const glass = ctx.createRadialGradient(x - r * .28, y - h * .30, r * .08, x, y, r);
      glass.addColorStop(0, 'rgba(231,250,228,.60)'); glass.addColorStop(.35, 'rgba(156,213,186,.24)'); glass.addColorStop(.72, 'rgba(34,97,77,.16)'); glass.addColorStop(1, 'rgba(183,231,211,.52)');
      ctx.fillStyle = glass; ctx.beginPath(); ctx.ellipse(x, y, r, h, 0, 0, TAU); ctx.fill();
      ctx.strokeStyle = 'rgba(220,244,220,.55)'; ctx.lineWidth = Math.max(.4, r * .12);
      ctx.beginPath(); ctx.ellipse(x, y, r * .82, h * .82, 0, .10, Math.PI * .68); ctx.stroke();
      ctx.fillStyle = 'rgba(250,255,238,.88)'; ctx.beginPath(); ctx.ellipse(x - r * .28, y - h * .35, r * .24, h * .17, -.45, 0, TAU); ctx.fill();
    }
    ctx.restore();
  }
  function lotusLeafSprite(age = 'green', ppu = 2) {
    const c = canvas(96 * ppu, 80 * ppu), ctx = c.getContext('2d');
    ctx.scale(ppu, ppu); ctx.translate(48, 40);
    const dry = age === 'dry', yellow = age === 'yellow', rnd = randomSeed(dry ? 143 : yellow ? 97 : 41);
    const path = new Path2D();
    for (let i = 0; i <= 100; i++) {
      const a = .15 + i / 100 * (TAU - .38), r = 39 * (1 + Math.sin(a * 11) * .035 + Math.sin(a * 5 + 1) * .03);
      const x = Math.cos(a) * r, y = Math.sin(a) * r * (dry ? .54 : .8);
      if (i === 0) path.moveTo(x, y); else path.lineTo(x, y);
    }
    path.lineTo(34, 0); path.closePath();
    const g = ctx.createRadialGradient(-10, -11, 2, 3, 4, 43);
    const colors = dry ? ['#ba985b', '#80613b', '#493d2e'] : yellow ? ['#d6bd60', '#9b9b47', '#566c37'] : ['#a5bd6c', '#608d53', '#2d604b'];
    colors.forEach((color, i) => g.addColorStop(i / 2, color));
    ctx.fillStyle = g; ctx.fill(path); ctx.strokeStyle = dry ? '#65503a' : '#3f6745'; ctx.lineWidth = .8; ctx.stroke(path);
    ctx.save(); ctx.clip(path);
    ctx.lineWidth = .45; ctx.strokeStyle = dry ? 'rgba(224,190,127,.07)' : 'rgba(225,230,146,.06)';
    for (let i = 0; i < 18; i++) {
      const a = i / 18 * TAU, x = Math.cos(a) * 42, y = Math.sin(a) * (dry ? 25 : 34);
      ctx.beginPath(); ctx.moveTo(2, 2); ctx.quadraticCurveTo(x * .55 + 2, y * .4 + 2, x, y); ctx.stroke();
      for (let j = 1; j <= 3; j++) {
        const q = j / 4; ctx.beginPath(); ctx.moveTo(x * q, y * q); ctx.lineTo(x * q - Math.sin(a) * 6, y * q + Math.cos(a) * 4); ctx.stroke();
      }
    }
    for (let i = 0; i < 700; i++) {
      ctx.fillStyle = rnd() < .5 ? 'rgba(234,223,154,.06)' : 'rgba(27,58,37,.07)';
      ctx.fillRect(rnd() * 90 - 45, rnd() * 70 - 35, .5 + rnd() * 1.5, .4 + rnd());
    }
    if (dry) {
      ctx.strokeStyle = 'rgba(58,43,29,.55)'; ctx.lineWidth = 1.4;
      for (const a of [.9, 2.5, 3.8, 5.3]) { ctx.beginPath(); ctx.moveTo(Math.cos(a) * 34, Math.sin(a) * 20); ctx.lineTo(Math.cos(a) * 17, Math.sin(a) * 11); ctx.stroke(); }
    }
    ctx.restore();
    ctx.fillStyle = dry ? '#6c5234' : '#b9c778'; ctx.beginPath(); ctx.ellipse(2, 2, 2.3, 1.8, 0, 0, TAU); ctx.fill();
    lotusDew(ctx, 2, 2, 39, dry ? 23 : 31, dry);
    return { canvas: c, ppu, px: .5, py: .5 };
  }
  function lotusFlowerSprite(bud = false, ppu = 2) {
    const c = canvas(84 * ppu, 84 * ppu), ctx = c.getContext('2d'); ctx.scale(ppu, ppu); ctx.translate(42, 42);
    const petal = (angle, length, width, inner) => {
      ctx.save(); ctx.rotate(angle);
      const p = new Path2D(); p.moveTo(0, 5); p.bezierCurveTo(-width, -length * .2, -width * .5, -length * .8, 0, -length); p.bezierCurveTo(width * .5, -length * .8, width, -length * .2, 0, 5);
      const g = ctx.createLinearGradient(0, 3, 0, -length); g.addColorStop(0, '#e9ce9f'); g.addColorStop(.35, inner ? '#fff1df' : '#f2d6ce'); g.addColorStop(.8, '#eba2b1'); g.addColorStop(1, '#bd627f');
      ctx.fillStyle = g; ctx.fill(p); ctx.strokeStyle = 'rgba(153,74,100,.11)'; ctx.lineWidth = .5; ctx.stroke(p);
      ctx.strokeStyle = 'rgba(255,241,226,.10)'; ctx.lineWidth = .3;
      for (const offset of [-.3, 0, .3]) { ctx.beginPath(); ctx.moveTo(0, 1); ctx.quadraticCurveTo(width * offset, -length * .45, 0, -length * .9); ctx.stroke(); }
      ctx.restore();
    };
    if (bud) {
      ctx.strokeStyle = '#5b7950'; ctx.lineWidth = 2.2; ctx.beginPath(); ctx.moveTo(0, 30); ctx.quadraticCurveTo(4, 16, 0, 2); ctx.stroke();
      petal(-.18, 23, 10, false); petal(.13, 26, 9, true);
    } else {
      for (let i = 0; i < 11; i++) petal(i / 11 * TAU, 35 + Math.sin(i * 2) * 2, 13, false);
      for (let i = 0; i < 8; i++) petal((i + .35) / 8 * TAU, 25, 11, true);
      for (let i = 0; i < 6; i++) petal((i + .1) / 6 * TAU, 15, 7, true);
      ctx.fillStyle = '#ddaf55'; ctx.beginPath(); ctx.arc(0, 0, 6, 0, TAU); ctx.fill();
      for (let i = 0; i < 15; i++) { const a = i / 15 * TAU; ctx.fillStyle = '#f6de87'; ctx.beginPath(); ctx.arc(Math.cos(a) * 6, Math.sin(a) * 6, 1.1, 0, TAU); ctx.fill(); }
      lotusDew(ctx, 0, 0, 35, 35, false, true);
    }
    return { canvas: c, ppu, px: .5, py: .5 };
  }
  function lotusPodSprite(dry = false, ppu = 2) {
    const c = canvas(60 * ppu, 86 * ppu), ctx = c.getContext('2d'); ctx.scale(ppu, ppu);
    const rnd = randomSeed(dry ? 263 : 167), noise = valueNoise(dry ? 61 : 53);
    ctx.strokeStyle = dry ? '#66583f' : '#355747'; ctx.lineWidth = 2.8; ctx.beginPath(); ctx.moveTo(25, 79); ctx.bezierCurveTo(32, 61, 26, 52, 29, 33); ctx.stroke();
    ctx.strokeStyle = dry ? '#b19d75' : '#8d9f61'; ctx.lineWidth = .8; ctx.stroke();
    const g = ctx.createLinearGradient(13, 13, 44, 38); g.addColorStop(0, dry ? '#a69167' : '#859a58'); g.addColorStop(.5, dry ? '#776344' : '#5d753f'); g.addColorStop(1, dry ? '#40392d' : '#294e3d'); ctx.fillStyle = g;
    ctx.beginPath(); ctx.moveTo(10, 22); ctx.lineTo(22, 42); ctx.quadraticCurveTo(30, 46, 38, 41); ctx.lineTo(50, 22); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = dry ? 'rgba(184,156,98,.26)' : 'rgba(142,161,80,.25)'; ctx.lineWidth = 1;
    for (let i = 0; i < 8; i++) { ctx.beginPath(); ctx.moveTo(12 + i * 5, 23); ctx.quadraticCurveTo(22 + i * 2, 34, 25 + i * 1.5, 41); ctx.stroke(); }
    const cap = new Path2D();
    for (let i = 0; i <= 64; i++) { const a = i / 64 * TAU, r = 1 + Math.sin(a * 9 + 1) * .025 + Math.cos(a * 5) * .03, x = 30 + Math.cos(a) * 21 * r, y = 21 + Math.sin(a) * 12.5 * r; i ? cap.lineTo(x, y) : cap.moveTo(x, y); } cap.closePath();
    const light = ctx.createLinearGradient(11, 10, 46, 33); light.addColorStop(0, dry ? '#c6ae7b' : '#b2b676'); light.addColorStop(.5, dry ? '#927d54' : '#819552'); light.addColorStop(1, dry ? '#5c523b' : '#486740');
    ctx.fillStyle = light; ctx.fill(cap);
    ctx.save(); ctx.clip(cap);
    for (let i = 0; i < 190; i++) {
      const x = 8 + rnd() * 44, y = 7 + rnd() * 29, v = noise(x * .32, y * .38);
      ctx.strokeStyle = v > .5 ? 'rgba(205,197,131,.17)' : 'rgba(36,58,40,.23)'; ctx.lineWidth = .4 + rnd() * 1.2;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 1 + rnd() * 2, y - .5 - rnd()); ctx.stroke();
    }
    for (const [x,y] of [[20,19],[29,14],[40,18],[18,25],[30,24],[40,27]]) {
      const hollow = ctx.createRadialGradient(x - .4, y + .5, .2, x, y, 3.6); hollow.addColorStop(0, dry ? '#2e2d25' : '#253e30'); hollow.addColorStop(.65, dry ? '#594d32' : '#47613b'); hollow.addColorStop(1, dry ? '#a39161' : '#92a25c');
      ctx.fillStyle = hollow; ctx.beginPath(); ctx.ellipse(x, y, 3.2, 2.7, -.2, 0, TAU); ctx.fill();
      ctx.strokeStyle = dry ? 'rgba(218,193,137,.5)' : 'rgba(202,207,133,.5)'; ctx.lineWidth = .55; ctx.beginPath(); ctx.ellipse(x, y, 3, 2.5, -.2, Math.PI, TAU); ctx.stroke();
    }
    ctx.restore();
    if (dry) { ctx.strokeStyle = 'rgba(239,241,228,.7)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.ellipse(30, 19, 20, 12, -.08, Math.PI, TAU); ctx.stroke(); }
    return { canvas: c, ppu, px: .5, py: .72 };
  }
  function lotusStemSprite(ppu = 2) {
    const c = canvas(68 * ppu, 94 * ppu), ctx = c.getContext('2d'); ctx.scale(ppu, ppu);
    ctx.strokeStyle = '#8e7755'; ctx.lineWidth = 2.4; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(22, 86); ctx.bezierCurveTo(20, 57, 34, 40, 29, 18); ctx.lineTo(42, 10); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(45, 87); ctx.quadraticCurveTo(39, 58, 51, 34); ctx.lineTo(43, 28); ctx.stroke();
    ctx.strokeStyle = 'rgba(226,216,186,.65)'; ctx.lineWidth = .65; ctx.beginPath(); ctx.moveTo(21, 84); ctx.quadraticCurveTo(24, 49, 29, 24); ctx.stroke();
    return { canvas: c, ppu, px: .5, py: .86 };
  }
  // A lotus lantern for moonlit water: pale paper petals round a small candle, seen from above.
  // It follows the pond's painted flowers — soft, low-contrast edges, muted peach and rose, broken
  // colour instead of flat vector fills — so it sits in the same picture as the lotuses.
  function lanternSprite(ppu = 2) {
    const c = canvas(60 * ppu, 60 * ppu), ctx = c.getContext('2d'); ctx.scale(ppu, ppu); ctx.translate(30, 30);
    const rnd = randomSeed(613), noise = valueNoise(37);
    const petal = (angle, len, wide, inner, alpha) => {
      ctx.save(); ctx.rotate(angle); ctx.globalAlpha = alpha;
      // A rounded paper petal, not a pointed ray: the tip is a soft arc.
      const p = new Path2D();
      p.moveTo(0, 3.5);
      p.bezierCurveTo(-wide, -len * .12, -wide * .95, -len * .62, -wide * .38, -len * .86);
      p.quadraticCurveTo(0, -len, wide * .38, -len * .86);
      p.bezierCurveTo(wide * .95, -len * .62, wide, -len * .12, 0, 3.5);
      const g = ctx.createLinearGradient(0, 3.5, 0, -len);
      if (inner) { g.addColorStop(0, '#fdeed9'); g.addColorStop(.5, '#f7d2ba'); g.addColorStop(1, '#e9ab90'); }
      else { g.addColorStop(0, '#f2d8c6'); g.addColorStop(.45, '#ecc0ac'); g.addColorStop(.8, '#dc9c8a'); g.addColorStop(1, '#c98477'); }
      ctx.fillStyle = g; ctx.fill(p);
      // A whisper of a fold down the middle, and a lit paper edge at the tip.
      ctx.globalAlpha = alpha * .38; ctx.strokeStyle = 'rgba(140,82,68,.9)'; ctx.lineWidth = .45;
      ctx.beginPath(); ctx.moveTo(0, 1.5); ctx.quadraticCurveTo(wide * .1, -len * .45, 0, -len * .88); ctx.stroke();
      ctx.globalAlpha = alpha * .32; ctx.strokeStyle = 'rgba(255,247,230,.95)'; ctx.lineWidth = .6; ctx.stroke(p);
      ctx.restore();
    };
    for (let i = 0; i < 8; i++) petal(i / 8 * TAU + .1, 20 + Math.sin(i * 1.7) * 1.4, 8.4, false, .94);
    for (let i = 0; i < 6; i++) petal((i + .45) / 6 * TAU, 13, 6.2, true, .92);
    // The candle: a warm bloom behind the petals' heart, not a white-hot point.
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 8);
    glow.addColorStop(0, 'rgba(255,236,186,.85)'); glow.addColorStop(.42, 'rgba(247,197,130,.45)'); glow.addColorStop(1, 'rgba(226,164,102,0)');
    ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(0, 0, 8, 0, TAU); ctx.fill();
    ctx.fillStyle = 'rgba(255,242,204,.9)'; ctx.beginPath(); ctx.arc(0, 0, 1.7, 0, TAU); ctx.fill();
    // Paper grain: tiny broken colour specks, the same brushwork as the flowers.
    for (let i = 0; i < 150; i++) {
      const a = rnd() * TAU, r = Math.sqrt(rnd()) * 20, x = Math.cos(a) * r, y = Math.sin(a) * r;
      ctx.fillStyle = noise(x * .22, y * .22) > .5 ? 'rgba(255,246,226,.06)' : 'rgba(122,74,60,.06)';
      ctx.fillRect(x, y, .8, .8);
    }
    // A hair of blur so the edge reads as painted, then the sprite is ready for the atlas.
    const soft = canvas(60 * ppu, 60 * ppu), sc = soft.getContext('2d');
    sc.filter = `blur(${.8 * ppu}px)`; sc.drawImage(c, 0, 0); sc.filter = 'none';
    return { canvas: soft, ppu, px: .5, py: .5 };
  }
  // A shallow lens of rain water resting on a lotus leaf, seen from above: an irregular soft rim,
  // the sky reflected across the top, a dark contact edge below and a small highlight on the surface.
  function leafWaterSprite(ppu = 2) {
    const c = canvas(56 * ppu, 42 * ppu), ctx = c.getContext('2d'); ctx.scale(ppu, ppu); ctx.translate(28, 21);
    const p = new Path2D();
    for (let i = 0; i <= 48; i++) {
      const a = i / 48 * TAU, r = 1 + Math.sin(a * 3 + 1.2) * .04 + Math.cos(a * 5) * .03, x = Math.cos(a) * 20 * r, y = Math.sin(a) * 13 * r;
      i ? p.lineTo(x, y) : p.moveTo(x, y);
    }
    p.closePath();
    const g = ctx.createLinearGradient(0, -13, 0, 13);
    g.addColorStop(0, 'rgba(214,238,232,.68)'); g.addColorStop(.45, 'rgba(150,190,183,.56)'); g.addColorStop(1, 'rgba(92,137,132,.6)');
    ctx.fillStyle = g; ctx.fill(p);
    ctx.save(); ctx.clip(p);
    const sky = ctx.createLinearGradient(0, -13, 0, 2);
    sky.addColorStop(0, 'rgba(238,249,242,.5)'); sky.addColorStop(1, 'rgba(238,249,242,0)');
    ctx.fillStyle = sky; ctx.fillRect(-22, -14, 44, 18);
    const dark = ctx.createLinearGradient(0, 3, 0, 13);
    dark.addColorStop(0, 'rgba(36,74,72,0)'); dark.addColorStop(1, 'rgba(28,60,58,.32)');
    ctx.fillStyle = dark; ctx.fillRect(-22, 2, 44, 12);
    ctx.restore();
    ctx.strokeStyle = 'rgba(228,248,240,.55)'; ctx.lineWidth = 1.1; ctx.stroke(p);
    ctx.strokeStyle = 'rgba(255,255,250,.75)'; ctx.lineWidth = .5;
    ctx.beginPath(); ctx.ellipse(-3, -3.5, 6.5, 2.4, -.35, 0, TAU); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,250,.8)'; ctx.beginPath(); ctx.ellipse(2.5, 1, 1.6, .9, -.3, 0, TAU); ctx.fill();
    return { canvas: c, ppu, px: .5, py: .5 };
  }
  // Keep the original painting's silhouettes, but repaint their photographic texture
  // in broken colour planes and radial brush marks to match the new illustrated pond.
  // This work happens once, before the shared atlas is uploaded.
  function paintLotusCutout(c, leaf, age) {
    const ctx = c.getContext('2d'), W = c.width, H = c.height, original = ctx.getImageData(0, 0, W, H);
    const soft = canvas(W, H), sc = soft.getContext('2d');
    sc.filter = 'blur(3px)'; sc.drawImage(c, 0, 0);
    const blurred = sc.getImageData(0, 0, W, H).data, data = original.data, noise = valueNoise(47 + age * 29);
    const tones = age === 2 ? [[40, 44, 39], [99, 83, 57], [166, 141, 86]] : age === 1 ? [[34, 62, 50], [119, 121, 57], [189, 166, 89]] : [[13, 48, 46], [31, 86, 73], [111, 162, 91]];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (!data[i + 3]) continue;
      const nx = (x - W * .49) / (W * .44), ny = (y - H * .52) / (H * .43), a = Math.atan2(ny, nx), r = Math.hypot(nx, ny);
      const luma = (blurred[i] * .3 + blurred[i + 1] * .59 + blurred[i + 2] * .11) / 255;
      const brush = Math.floor(noise(x / 11, y / 8) * 6) / 5 - .5;
      if (leaf) {
        const fold = Math.cos(a * 13 + r * 2) * .011 + Math.sin(a * 6 - r * 3) * .008;
        const q = clamp01(.53 - nx * .13 - ny * .18 + fold + brush * .08 + (luma - .4) * .065 - smooth(.83, 1.12, r) * .17);
        const k = q < .5 ? 0 : 1, t = q < .5 ? q * 2 : q * 2 - 1;
        for (let ch = 0; ch < 3; ch++) data[i + ch] = mix(tones[k][ch], tones[k + 1][ch], t) + (noise(x / 2.5, y / 3) - .5) * 2;
      } else {
        const green = blurred[i + 1] > blurred[i] * 1.06 && y > H * .48;
        const gold = blurred[i] > blurred[i + 2] * 1.3 && blurred[i + 1] > blurred[i + 2] * 1.18;
        const colors = green ? [[27, 61, 49], [108, 137, 78]] : gold ? [[145, 111, 52], [230, 204, 113]] : [[115, 65, 87], [246, 220, 212]];
        const q = clamp01((luma - .21) / .69 + brush * .025 - nx * .045 - ny * .035);
        for (let ch = 0; ch < 3; ch++) data[i + ch] = mix(mix(colors[0][ch], colors[1][ch], q), blurred[i + ch], gold || green ? .1 : .15) + (noise(x / 3, y / 4) - .5) * 1.5;
      }
    }
    ctx.putImageData(original, 0, 0);
    if (!leaf) { if (age === 3) lotusDew(ctx, W * .5, H * .5, W * .43, H * .43, false, true); return; }
    ctx.save(); ctx.globalCompositeOperation = 'source-atop'; ctx.lineCap = 'round';
    const rnd = randomSeed(93), cx = W * .49, cy = H * .52;
    for (let j = 0; j < 16; j++) {
      const a = j / 16 * TAU + .04, ex = Math.cos(a) * W * .44, ey = Math.sin(a) * H * .42;
      ctx.strokeStyle = age === 2 ? 'rgba(194,173,118,.04)' : 'rgba(192,211,130,.045)'; ctx.lineWidth = .75 + rnd() * .2;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.quadraticCurveTo(cx + ex * .5 - ey * .035, cy + ey * .48 + ex * .025, cx + ex * .94, cy + ey * .94); ctx.stroke();
      // Short irregular strokes follow the veins rather than speckling the whole leaf.
      for (let k = 1; k < 6; k++) {
        const t = k / 7, px = cx + ex * t, py = cy + ey * t, side = k % 2 ? 1 : -1;
        ctx.strokeStyle = k % 3 ? 'rgba(174,196,118,.02)' : 'rgba(8,46,45,.03)'; ctx.lineWidth = 1.2 + rnd() * 1;
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + ex * .07 - ey * side * .09, py + ey * .07 + ex * side * .06); ctx.stroke();
      }
    }
    ctx.fillStyle = age === 2 ? '#99825b' : '#9eae6e'; ctx.beginPath(); ctx.ellipse(cx, cy, 3, 2, -.3, 0, TAU); ctx.fill(); ctx.restore();
    lotusDew(ctx, cx, cy, W * .44, H * .42, age === 2);
  }
  function originalLotusSprites(image) {
    const sprites = {};
    for (const [i, name] of ['lotusLeaf','lotusYellowLeaf','lotusDryLeaf','lotusFlower','lotusBud'].entries()) {
      const w = i < 3 ? 192 : 168, h = i < 3 ? 160 : 168, c = canvas(w, h);
      c.getContext('2d').drawImage(image, i * 192 + (192 - w) / 2, 0, w, h, 0, 0, w, h);
      paintLotusCutout(c, i < 3, i);
      let painted = c, py = i === 4 ? .82 : .5;
      if (i === 3) {
        painted = canvas(w, 208); const ctx = painted.getContext('2d');
        ctx.lineCap = 'round'; ctx.strokeStyle = '#264f43'; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(85, 188); ctx.bezierCurveTo(82, 170, 91, 151, 83, 126); ctx.stroke();
        ctx.strokeStyle = '#839b65'; ctx.lineWidth = 1.2; ctx.stroke();
        ctx.drawImage(c, 0, 0); py = .86;
      }
      sprites[name] = { canvas: painted, ppu: 2, px: .5, py };
    }
    return sprites;
  }
  // Detached flowers and leaves keep the colours and brushwork of the seasonal paintings.
  function driftingSprites(image, seasons) {
    const sprites = {};
    for (const defs of Object.values(seasons)) for (const d of defs) {
      const c = canvas(d.w, d.h);
      c.getContext('2d').drawImage(image, d.tx, d.ty, d.w, d.h, 0, 0, d.w, d.h);
      sprites[d.sprite] = { canvas: c, ppu: 1, px: .5, py: .5 };
    }
    return sprites;
  }
  function submergedGrassSprite(ppu = 2) {
    const c = canvas(88 * ppu, 132 * ppu), ctx = c.getContext('2d');
    ctx.scale(ppu, ppu); ctx.translate(44, 124); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    // Layered, brush-like pond grass: rounded blades, broad ribbon leaves and tiny seed heads.
    for (let i = 0; i < 19; i++) {
      const x = (i - 9) * 3.9, lean = Math.sin(i * 2.7) * 10 + (i - 9) * 1.8, top = 72 + (i % 5) * 9;
      ctx.beginPath(); ctx.moveTo(x, 1); ctx.bezierCurveTo(x - lean * .35, -23, x + lean, -54, x + lean * .62, -top);
      ctx.strokeStyle = i % 5 === 0 ? 'rgba(31,91,66,.88)' : i % 3 === 0 ? 'rgba(70,141,83,.86)' : 'rgba(104,164,93,.8)';
      ctx.lineWidth = 1.35 + (i % 4) * .45; ctx.stroke();
      if (i % 3 === 0) {
        const tx = x + lean * .62, ty = -top + 4;
        ctx.beginPath(); ctx.moveTo(x, -12); ctx.quadraticCurveTo(x + lean * .2, -30, tx, ty); ctx.quadraticCurveTo(x + lean * .4, -29, x, -12); ctx.fillStyle = 'rgba(83,153,91,.42)'; ctx.fill();
      }
      if (i % 6 === 2) {
        ctx.fillStyle = 'rgba(175,177,101,.72)';
        for (let k = 0; k < 4; k++) ctx.beginPath(), ctx.arc(x + lean * .55 + Math.sin(k * 2) * 2, -top - k * 3, 1.15, 0, TAU), ctx.fill();
      }
    }
    ctx.fillStyle = 'rgba(30,73,54,.52)'; ctx.beginPath(); ctx.ellipse(0, 3, 31, 6, 0, 0, TAU); ctx.fill();
    return { canvas: c, ppu, px: .5, py: 1 };
  }
  function miscSprites(previewOnly = false) {
    const fins = {
      fin: finSprite(4, false, 'koi'), finMoto: finSprite(4, true, 'koi'),
      finRound: finSprite(4, false, 'round'), finLong: finSprite(4, false, 'long'),
      finSmall: finSprite(4, false, 'small'), finPointed: finSprite(4, false, 'pointed'), finDragon: finSprite(4, false, 'dragon')
    };
    if (previewOnly) return fins;
    const s = { ...fins, pellet: pelletSprite(), dot: dotSprite(), flake: flakeSprite(), streak: streakSprite(), ring: ringSprite(), petal: petalSprite(), submergedGrass: submergedGrassSprite() };
    Object.assign(s, { lotusLeaf: lotusLeafSprite(), lotusYellowLeaf: lotusLeafSprite('yellow'), lotusDryLeaf: lotusLeafSprite('dry'), lotusFlower: lotusFlowerSprite(), lotusBud: lotusFlowerSprite(true), lotusPod: lotusPodSprite(), lotusDryPod: lotusPodSprite(true), lotusStem: lotusStemSprite(), lantern: lanternSprite(), leafWater: leafWaterSprite() });
    for (let v = 0; v < TURTLES.length; v++) { const t = turtleSprites(v); for (const k in t) s[`turtle${v}_${k}`] = t[k]; }
    for (let b = 0; b < BUTTERFLIES.length; b++) { const t = butterflySprites(b); s[`bf${b}_wing`] = t.wing; s[`bf${b}_body`] = t.body; }
    for (let d = 0; d < DRAGONFLIES.length; d++) { const t = dragonflySprites(d); s[`df${d}_wing`] = t.wing; s[`df${d}_body`] = t.body; }
    for (let v = 0; v < CRABS.length; v++) { const t = crabSprites(v); for (const k in t) s[`crab${v}_${k}`] = t[k]; }
    for (let v = 0; v < FROGS.length; v++) { const t = frogSprites(v); for (const k in t) s[`frog${v}_${k}`] = t[k]; }
    return s;
  }
  root.PondArt = { fishSprite, fishLayers, halfWidth, girthOf, turtleShellHalfWidth, turtleSprites, miscSprites, originalLotusSprites, driftingSprites, valueNoise, TURTLE_COUNT: TURTLES.length, BUTTERFLY_COUNT: BUTTERFLIES.length, DRAGONFLY_COUNT: DRAGONFLIES.length, CRAB_COUNT: CRABS.length, FROG_COUNT: FROGS.length };
})(window);
