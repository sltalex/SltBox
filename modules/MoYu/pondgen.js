/* 鱼池拼装：先生成一块块石头、碎石和小植物的小图，再像拼图一样堆出鱼塘的轮廓与四季景致。
 * 每一季都用同一套石头做底（原始荒芜的鱼池），再按季节把草、花、叶、枝拼上去；
 * 生成的图与过去的四季底图一样交给遮罩与着色器，所以鱼、龟、荷花、雨雪、焦散全部照旧。 */
(function (root) {
  const core = root.PondCore || (typeof require === 'function' ? require('./core.js') : null);
  const TAU = Math.PI * 2;
  const DESIGN = core.DESIGN_SPACE;
  const mix = (a, b, t) => a + (b - a) * t;
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const hex = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const rgba = (c, a = 1) => `rgba(${Math.round(clamp(c[0], 0, 255))},${Math.round(clamp(c[1], 0, 255))},${Math.round(clamp(c[2], 0, 255))},${a})`;
  const shade = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
  const hash = text => { let h = 2166136261; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  function canvas(w, h) { const c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h)); return c; }

  // 岸边与池底用同一套石头：石板青灰（与画作里岸石实测的颜色一致），个别偏暖或偏冷。
  const STONE_TONES = [[96, 110, 122], [84, 98, 110], [108, 118, 126], [92, 100, 104], [112, 116, 112], [78, 92, 108]];

  const SEASON_ART = {
    spring: {
      ground: ['#6f8c57', '#7c9a61', '#5f7c4c'], dirt: [78, 66, 50], gravel: .5,
      grass: ['#6fa24a', '#8dbb58', '#55873c'], grassCount: 520, grassSize: [26, 62],
      flowers: ['#f6d7e2', '#fff4c9', '#f2a9c4', '#ffffff', '#ffd9a8'], flowerCount: 190,
      fallen: null, fallenCount: 0,
      twig: '#4a3528', canopyLeaf: [[88, 128, 60], [78, 118, 52], [98, 136, 66]], canopyBlossom: [[247, 198, 214], [251, 227, 236], [255, 255, 255], [242, 178, 202]],
      moss: .55, snow: 0
    },
    summer: {
      ground: ['#4f7243', '#5b8049', '#44663b'], dirt: [62, 58, 44], gravel: .4,
      grass: ['#3f7a35', '#4f8f3e', '#2f662c', '#5c9a44'], grassCount: 760, grassSize: [34, 86],
      flowers: ['#f5e08a', '#ffffff', '#f0b6c8'], flowerCount: 70,
      fallen: null, fallenCount: 0,
      twig: '#3d2c22', canopyLeaf: [[58, 112, 40], [48, 100, 36], [70, 122, 46], [52, 106, 44]], canopyBlossom: [],
      moss: .8, snow: 0
    },
    autumn: {
      ground: ['#6f6a45', '#7d7249', '#615a3d'], dirt: [70, 54, 38], gravel: .7,
      grass: ['#a08a4e', '#8f7a45', '#b59a56', '#96814a'], grassCount: 380, grassSize: [26, 58],
      flowers: [], flowerCount: 0,
      fallen: [[200, 98, 40], [216, 138, 44], [176, 62, 42], [226, 170, 58], [152, 82, 44]], fallenCount: 900,
      twig: '#3a2a20', canopyLeaf: [[200, 110, 40], [214, 140, 46], [178, 70, 44], [224, 168, 58], [190, 92, 52]], canopyBlossom: [],
      moss: .2, snow: 0
    },
    winter: {
      ground: ['#dde6ee', '#cfdbe6', '#e8eff5'], dirt: [150, 160, 170], gravel: .35,
      grass: ['#8c9488', '#7b8378', '#9aa296'], grassCount: 150, grassSize: [22, 46],
      flowers: [], flowerCount: 0,
      fallen: null, fallenCount: 0,
      twig: '#4a3f38', canopyLeaf: [], canopyBlossom: [[240, 246, 252], [228, 238, 246], [248, 251, 254]],
      moss: 0, snow: 1
    }
  };

  // ---------- 小图块 ----------
  function stoneSprite(seed, { tone = STONE_TONES[0], moss = 0, snow = 0, ppu = 1, size = 120 } = {}) {
    const r = core.randomSeed(seed), S = Math.ceil(size * ppu) + 8, c = canvas(S, S), ctx = c.getContext('2d');
    ctx.scale(ppu, ppu); ctx.translate(S / ppu / 2, S / ppu / 2);
    const n = 9 + Math.floor(r() * 4), pts = [], rx = size * (.44 + r() * .06), ry = size * (.34 + r() * .08);
    for (let i = 0; i < n; i++) { const a = i / n * TAU + r() * .18, k = .86 + r() * .28; pts.push([Math.cos(a) * rx * k, Math.sin(a) * ry * k]); }
    const blob = () => { ctx.beginPath(); pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.closePath(); };
    const g = ctx.createLinearGradient(0, -ry, 0, ry);
    g.addColorStop(0, rgba(shade(tone, 1.22))); g.addColorStop(.55, rgba(tone)); g.addColorStop(1, rgba(shade(tone, .7)));
    blob(); ctx.fillStyle = g; ctx.fill();
    // 石面的几块明暗与斑点，全部画在轮廓以内，不需要裁剪
    for (let i = 0; i < 5; i++) {
      const a = r() * TAU, d = r() * .35, w = rx * (.18 + r() * .2);
      ctx.beginPath(); ctx.ellipse(Math.cos(a) * rx * d, Math.sin(a) * ry * d, w, w * .55, r() * TAU, 0, TAU);
      ctx.fillStyle = rgba(shade(tone, .8 + r() * .45), .3); ctx.fill();
    }
    for (let i = 0; i < 22; i++) {
      const a = r() * TAU, d = Math.sqrt(r()) * .78;
      ctx.beginPath(); ctx.arc(Math.cos(a) * rx * d, Math.sin(a) * ry * d, .7 + r() * 1.4, 0, TAU);
      ctx.fillStyle = rgba(shade(tone, r() < .5 ? .68 : 1.32), .5); ctx.fill();
    }
    if (moss > 0) for (let i = 0; i < Math.round(7 * moss); i++) {
      const a = -Math.PI * (.15 + r() * .7), d = .35 + r() * .45;
      ctx.beginPath(); ctx.ellipse(Math.cos(a) * rx * d, Math.sin(a) * ry * d, rx * (.1 + r() * .16), ry * (.08 + r() * .12), r() * TAU, 0, TAU);
      ctx.fillStyle = rgba([84 + r() * 30, 128 + r() * 34, 66 + r() * 20], .6); ctx.fill();
    }
    if (snow > 0) {
      ctx.beginPath(); ctx.ellipse(0, -ry * .5, rx * .72, ry * .38, 0, 0, TAU);
      ctx.fillStyle = rgba([242, 247, 252], .92 * snow); ctx.fill();
      ctx.beginPath(); ctx.ellipse(-rx * .18, -ry * .62, rx * .36, ry * .18, -.2, 0, TAU);
      ctx.fillStyle = rgba([255, 255, 255], .75 * snow); ctx.fill();
    }
    ctx.lineWidth = 1.6; ctx.strokeStyle = rgba(shade(tone, .5), .5); blob(); ctx.stroke();
    return { canvas: c, ppu, px: .5, py: .5 };
  }

  function grassSprite(seed, colors, ppu = 1, size = 60) {
    const r = core.randomSeed(seed), w = size, h = size * 1.1, c = canvas(w * ppu, h * ppu), ctx = c.getContext('2d');
    ctx.scale(ppu, ppu); ctx.translate(w / 2, h - 2); ctx.lineCap = 'round';
    const blades = 7 + Math.floor(r() * 6);
    for (let i = 0; i < blades; i++) {
      const x = (r() - .5) * w * .34, lean = (r() - .5) * w * .7, top = h * (.45 + r() * .5), tone = hex(colors[Math.floor(r() * colors.length)]);
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.quadraticCurveTo(x + lean * .35, -top * .55, x + lean, -top);
      ctx.strokeStyle = rgba(shade(tone, .8 + r() * .35)); ctx.lineWidth = 1.6 + r() * 2.2; ctx.stroke();
    }
    return { canvas: c, ppu, px: .5, py: 1 };
  }

  function flowerSprite(seed, colors, ppu = 1, size = 22) {
    const r = core.randomSeed(seed), S = size * 1.5, c = canvas(S * ppu, S * ppu), ctx = c.getContext('2d');
    ctx.scale(ppu, ppu); ctx.translate(S / 2, S / 2);
    const tone = hex(colors[Math.floor(r() * colors.length)]), petals = 5 + Math.floor(r() * 2);
    for (let i = 0; i < petals; i++) {
      const a = i / petals * TAU + r() * .3;
      ctx.beginPath(); ctx.ellipse(Math.cos(a) * size * .28, Math.sin(a) * size * .28, size * .24, size * .15, a, 0, TAU);
      ctx.fillStyle = rgba(shade(tone, .92 + r() * .16)); ctx.fill();
    }
    ctx.beginPath(); ctx.arc(0, 0, size * .13, 0, TAU); ctx.fillStyle = rgba([238, 196, 72]); ctx.fill();
    return { canvas: c, ppu, px: .5, py: .5 };
  }

  function leafSprite(seed, colors, ppu = 1, size = 24) {
    const r = core.randomSeed(seed), S = size * 1.4, c = canvas(S * ppu, S * ppu), ctx = c.getContext('2d');
    ctx.scale(ppu, ppu); ctx.translate(S / 2, S / 2);
    const tone = Array.isArray(colors[0]) ? colors[Math.floor(r() * colors.length)] : hex(colors[Math.floor(r() * colors.length)]);
    ctx.beginPath(); ctx.moveTo(-size * .5, 0); ctx.quadraticCurveTo(0, -size * .42, size * .5, 0); ctx.quadraticCurveTo(0, size * .42, -size * .5, 0);
    ctx.fillStyle = rgba(shade(tone, .85 + r() * .3)); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-size * .5, 0); ctx.lineTo(size * .5, 0); ctx.strokeStyle = rgba(shade(tone, .62), .7); ctx.lineWidth = 1; ctx.stroke();
    return { canvas: c, ppu, px: .5, py: .5 };
  }

  // 树冠上的一簇花或叶：颜色要落在遮罩的提取范围内（比水色暖、够亮），才会被当成水面之上的枝叶。
  function clusterSprite(seed, colors, ppu = 1, size = 70) {
    const r = core.randomSeed(seed), S = size * 1.2, c = canvas(S * ppu, S * ppu), ctx = c.getContext('2d');
    ctx.scale(ppu, ppu); ctx.translate(S / 2, S / 2);
    const count = 9 + Math.floor(r() * 7);
    for (let i = 0; i < count; i++) {
      const a = r() * TAU, d = Math.sqrt(r()) * size * .42, tone = colors[Math.floor(r() * colors.length)], w = size * (.13 + r() * .1);
      ctx.beginPath(); ctx.ellipse(Math.cos(a) * d, Math.sin(a) * d, w, w * (.55 + r() * .3), r() * TAU, 0, TAU);
      ctx.fillStyle = rgba(shade(tone, .9 + r() * .22)); ctx.fill();
    }
    return { canvas: c, ppu, px: .5, py: .5 };
  }

  // ---------- 几何 ----------
  function inPoly(poly, x, y) {
    let hit = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) hit = !hit;
    }
    return hit;
  }
  const toDesign = (points, k) => points.map(([u, v]) => [u * DESIGN.width, v * DESIGN.height]);
  function tracePoly(ctx, pts) { ctx.beginPath(); pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.closePath(); }
  // 沿多边形边界按间距取点，并给出朝外的法线（岸线外侧为岸）
  function walkEdge(pts, step) {
    const out = [], n = pts.length;
    let area = 0;
    for (let i = 0; i < n; i++) { const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % n]; area += x0 * y1 - x1 * y0; }
    const sign = area > 0 ? 1 : -1;
    for (let i = 0; i < n; i++) {
      const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % n], len = Math.hypot(x1 - x0, y1 - y0), count = Math.max(1, Math.round(len / step));
      const nx = (y1 - y0) / (len || 1) * sign, ny = -(x1 - x0) / (len || 1) * sign;
      for (let s = 0; s < count; s++) { const t = (s + .5) / count; out.push({ x: mix(x0, x1, t), y: mix(y0, y1, t), nx, ny, len: len / count }); }
    }
    return out;
  }
  function edgeDistance(pts, x, y) {
    let best = Infinity;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [x0, y0] = pts[j], [x1, y1] = pts[i], dx = x1 - x0, dy = y1 - y0, t = clamp(((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy || 1), 0, 1);
      best = Math.min(best, Math.hypot(x - x0 - dx * t, y - y0 - dy * t));
    }
    return best;
  }

  function drawSprite(ctx, sprite, x, y, angle, scale, alpha = 1) {
    const w = sprite.canvas.width / sprite.ppu * scale, h = sprite.canvas.height / sprite.ppu * scale;
    ctx.save(); ctx.translate(x, y); ctx.rotate(angle); ctx.globalAlpha = alpha;
    ctx.drawImage(sprite.canvas, -w * sprite.px, -h * sprite.py, w, h); ctx.restore();
  }
  function shadowUnder(ctx, x, y, rx, ry, alpha) {
    ctx.beginPath(); ctx.ellipse(x + rx * .12, y + ry * .34, rx * .96, ry * .78, 0, 0, TAU);
    ctx.fillStyle = `rgba(18,26,30,${alpha})`; ctx.fill();
  }

  // 干地遮罩：水域之外、加上标注为露出水面的石头
  function dryMask(map, k) {
    const c = canvas(DESIGN.width * k, DESIGN.height * k), ctx = c.getContext('2d');
    ctx.scale(k, k);
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, DESIGN.width, DESIGN.height);
    ctx.globalCompositeOperation = 'destination-out';
    tracePoly(ctx, toDesign(map.water, k)); ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#fff';
    for (const rock of map.rocks) { tracePoly(ctx, toDesign(rock, k)); ctx.fill(); }
    return c;
  }
  // 只把图层留在干地上的部分贴回去
  function stampDry(ctx, layer, mask, k) {
    const lctx = layer.getContext('2d');
    lctx.save(); lctx.setTransform(1, 0, 0, 1, 0, 0); lctx.globalCompositeOperation = 'destination-in'; lctx.drawImage(mask, 0, 0); lctx.restore();
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(layer, 0, 0); ctx.restore();
  }
  function newLayer(k) { const c = canvas(DESIGN.width * k, DESIGN.height * k), ctx = c.getContext('2d'); ctx.scale(k, k); return [c, ctx]; }

  // ---------- 拼装 ----------
  function buildPond(season, opts = {}) {
    const width = opts.width || 3840, height = opts.height || Math.round(width * DESIGN.height / DESIGN.width);
    const k = width / DESIGN.width, art = SEASON_ART[season] || SEASON_ART.spring;
    const map = core.POND_MAPS[season] || core.POND_MAPS.spring;
    const floaters = root.PondScene && root.PondScene.floaterDefinitions ? root.PondScene.floaterDefinitions(season) : [];
    const canopy = root.PondScene && root.PondScene.CANOPIES ? root.PondScene.CANOPIES[season] : null;
    const water = toDesign(map.water, k), rocks = map.rocks.map(p => toDesign(p, k));
    const isDry = (x, y) => !inPoly(water, x, y) || rocks.some(p => inPoly(p, x, y));
    const rnd = core.randomSeed(hash(season) + 11);
    const ppu = clamp(Math.round(k * 2) / 2, .5, 1.5);
    // 岸上的石头带青苔、冬天带雪；池底的石头是光石头（雪不会落到水下）
    const stones = Array.from({ length: 12 }, (_, i) => stoneSprite(hash(season) + i * 97, { tone: STONE_TONES[i % STONE_TONES.length], moss: art.moss, snow: art.snow, ppu, size: 150 }));
    const bedStones = Array.from({ length: 12 }, (_, i) => stoneSprite(hash(season) + 300 + i * 53, { tone: STONE_TONES[i % STONE_TONES.length], ppu, size: 150 }));
    const pebbles = Array.from({ length: 10 }, (_, i) => stoneSprite(hash(season) + 500 + i * 31, { tone: STONE_TONES[(i * 3) % STONE_TONES.length], ppu, size: 40 }));
    const grass = Array.from({ length: 8 }, (_, i) => grassSprite(hash(season) + 900 + i * 17, art.grass, ppu, 60));
    const flowers = art.flowers.length ? Array.from({ length: 8 }, (_, i) => flowerSprite(hash(season) + 1300 + i * 13, art.flowers, ppu, 22)) : [];
    const fallen = art.fallen ? Array.from({ length: 8 }, (_, i) => leafSprite(hash(season) + 1700 + i * 7, art.fallen, ppu, 26)) : [];
    const clusterColors = [...art.canopyLeaf, ...art.canopyBlossom, ...art.canopyBlossom];
    const clusters = clusterColors.length ? Array.from({ length: 12 }, (_, i) => clusterSprite(hash(season) + 2100 + i * 29, clusterColors, ppu, 92)) : [];

    const out = canvas(width, height), ctx = out.getContext('2d');
    ctx.scale(k, k);

    // 1. 地面：底色 + 大块深浅 + 散落的碎石
    const ground = ctx.createLinearGradient(0, 0, 0, DESIGN.height);
    art.ground.forEach((c, i) => ground.addColorStop(i / (art.ground.length - 1), c));
    ctx.fillStyle = ground; ctx.fillRect(0, 0, DESIGN.width, DESIGN.height);
    for (let i = 0; i < 320; i++) {
      const tone = hex(art.ground[Math.floor(rnd() * art.ground.length)]), x = rnd() * DESIGN.width, y = rnd() * DESIGN.height, r = 70 + rnd() * 210;
      const soft = ctx.createRadialGradient(x, y, 0, x, y, r);
      soft.addColorStop(0, rgba(shade(tone, .74 + rnd() * .56), .16 + rnd() * .14)); soft.addColorStop(1, rgba(tone, 0));
      ctx.fillStyle = soft; ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    for (let i = 0; i < 620 * art.gravel; i++) {
      const x = rnd() * DESIGN.width, y = rnd() * DESIGN.height;
      if (!isDry(x, y)) continue;
      drawSprite(ctx, pebbles[Math.floor(rnd() * pebbles.length)], x, y, rnd() * TAU, .35 + rnd() * .5, .55 + rnd() * .4);
    }

    // 2. 池底：先铺深色水底，再撒碎石与大石，最后罩上水色（着色器会把水色还原成清透的水）
    ctx.save(); tracePoly(ctx, water); ctx.clip();
    const bedBase = ctx.createRadialGradient(DESIGN.width * .5, DESIGN.height * .52, 60, DESIGN.width * .5, DESIGN.height * .52, DESIGN.width * .46);
    bedBase.addColorStop(0, '#2c6a5c'); bedBase.addColorStop(.7, '#3a7e6b'); bedBase.addColorStop(1, '#478c76');
    ctx.fillStyle = bedBase; ctx.fillRect(0, 0, DESIGN.width, DESIGN.height);
    for (let i = 0; i < 900; i++) {
      const x = rnd() * DESIGN.width, y = rnd() * DESIGN.height;
      if (!inPoly(water, x, y)) continue;
      drawSprite(ctx, pebbles[Math.floor(rnd() * pebbles.length)], x, y, rnd() * TAU, .5 + rnd() * .9, .8 + rnd() * .2);
    }
    for (let i = 0; i < 34; i++) {
      const x = rnd() * DESIGN.width, y = rnd() * DESIGN.height;
      if (!inPoly(water, x, y) || edgeDistance(water, x, y) < 90) continue;
      const s = .45 + rnd() * .55;
      shadowUnder(ctx, x, y, 60 * s, 34 * s, .22);
      drawSprite(ctx, bedStones[Math.floor(rnd() * bedStones.length)], x, y, rnd() * TAU, s, .92);
    }
    ctx.fillStyle = 'rgba(44,128,104,.34)'; ctx.fillRect(0, 0, DESIGN.width, DESIGN.height);
    const deep = ctx.createRadialGradient(DESIGN.width * .5, DESIGN.height * .52, 40, DESIGN.width * .5, DESIGN.height * .52, DESIGN.width * .42);
    deep.addColorStop(0, 'rgba(22,74,68,.3)'); deep.addColorStop(1, 'rgba(22,74,68,0)');
    ctx.fillStyle = deep; ctx.fillRect(0, 0, DESIGN.width, DESIGN.height);
    ctx.restore();

    // 3. 岸线：先沿水岸铺一圈湿土，再一块块堆石头，小的塞缝，大的压阵，自上而下叠出层次
    const edge = walkEdge(water, 24), shore = [];
    for (const p of edge) {
      const r = 60 + rnd() * 70, dirt = ctx.createRadialGradient(p.x + p.nx * 24, p.y + p.ny * 24, 0, p.x + p.nx * 24, p.y + p.ny * 24, r);
      dirt.addColorStop(0, rgba(art.dirt, .34)); dirt.addColorStop(1, rgba(art.dirt, 0));
      ctx.fillStyle = dirt; ctx.fillRect(p.x + p.nx * 24 - r, p.y + p.ny * 24 - r, r * 2, r * 2);
    }
    for (const p of edge) {
      const big = rnd() < .16, size = big ? 96 + rnd() * 74 : 38 + rnd() * 52;
      shore.push({ x: p.x + p.nx * size * .2 + (rnd() - .5) * 8, y: p.y + p.ny * size * .2 + (rnd() - .5) * 8, size, a: rnd() * TAU, stone: Math.floor(rnd() * stones.length) });
      if (rnd() < .7) { const s2 = 18 + rnd() * 26; shore.push({ x: p.x - p.nx * s2 * .3 + (rnd() - .5) * 14, y: p.y - p.ny * s2 * .3 + (rnd() - .5) * 14, size: s2, a: rnd() * TAU, stone: Math.floor(rnd() * pebbles.length), pebble: true }); }
      if (big) for (let i = 0; i < 2; i++) { const s3 = 44 + rnd() * 44; shore.push({ x: p.x + p.nx * (size * .5 + s3 * .3) + (rnd() - .5) * 20, y: p.y + p.ny * (size * .5 + s3 * .3) + (rnd() - .5) * 20, size: s3, a: rnd() * TAU, stone: Math.floor(rnd() * stones.length) }); }
    }
    shore.sort((a, b) => a.y - b.y);
    for (const s of shore) {
      const sprite = s.pebble ? pebbles[s.stone] : stones[s.stone], scale = s.size / (s.pebble ? 40 : 150);
      shadowUnder(ctx, s.x, s.y, s.size * .44, s.size * .3, s.pebble ? .16 : .26);
      drawSprite(ctx, sprite, s.x, s.y, s.a, scale);
    }

    // 4. 露出水面的大石与标注石头：只画在干地上，和遮罩、游动边界保持一致
    const mask = dryMask(map, k), [rockLayer, rctx] = newLayer(k);
    for (const f of floaters) {
      if (f[3] !== 'r') continue;
      const [x, y, rx, , ry = rx] = f, size = Math.max(rx, ry) * 2.1;
      shadowUnder(rctx, x, y, rx * .95, ry * .8, .3);
      drawSprite(rctx, stones[Math.floor(rnd() * stones.length)], x, y, rnd() * TAU, size / 150);
      for (let i = 0; i < 3; i++) { const a = rnd() * TAU, d = .5 + rnd() * .5, s2 = size * (.28 + rnd() * .22); drawSprite(rctx, stones[Math.floor(rnd() * stones.length)], x + Math.cos(a) * rx * d, y + Math.sin(a) * ry * d, rnd() * TAU, s2 / 150); }
    }
    for (const poly of rocks) {
      const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length, cy = poly.reduce((s, p) => s + p[1], 0) / poly.length;
      const reach = Math.max(...poly.map(([x, y]) => Math.hypot(x - cx, y - cy)));
      shadowUnder(rctx, cx, cy, reach * .9, reach * .62, .3);
      for (let i = 0; i < 4; i++) { const a = rnd() * TAU, d = i ? rnd() * reach * .5 : 0, s2 = reach * (i ? .9 + rnd() * .5 : 1.7); drawSprite(rctx, stones[Math.floor(rnd() * stones.length)], cx + Math.cos(a) * d, cy + Math.sin(a) * d * .7, rnd() * TAU, s2 / 150); }
    }
    stampDry(ctx, rockLayer, mask, k);

    // 5. 岸边植物：按季节拼草、花、落叶，靠近水岸更密
    const [floraLayer, fctx] = newLayer(k), plants = [];
    const place = (count, near) => { for (let i = 0, tries = 0; i < count && tries < count * 30; tries++) { const x = rnd() * DESIGN.width, y = rnd() * DESIGN.height; if (!isDry(x, y)) continue; const d = edgeDistance(water, x, y); if (rnd() > (near ? 1 - clamp(d / 520, 0, 1) * .75 : 1)) continue; plants.push({ x, y, d }); i++; } };
    place(art.grassCount, true);
    for (const p of plants) { const s = (art.grassSize[0] + rnd() * (art.grassSize[1] - art.grassSize[0])) / 60; drawSprite(fctx, grass[Math.floor(rnd() * grass.length)], p.x, p.y, (rnd() - .5) * .5, s, .92); }
    if (flowers.length) { place(art.flowerCount, true); for (const p of plants.slice(-art.flowerCount)) drawSprite(fctx, flowers[Math.floor(rnd() * flowers.length)], p.x, p.y - 10, rnd() * TAU, .5 + rnd() * .5, .95); }
    if (fallen.length) { place(art.fallenCount, false); for (const p of plants.slice(-art.fallenCount)) drawSprite(fctx, fallen[Math.floor(rnd() * fallen.length)], p.x, p.y, rnd() * TAU, .9 + rnd() * 1.1, .92); }
    stampDry(ctx, floraLayer, mask, k);

    // 6. 水面上的花与花瓣：它们会被遮罩从图里抠出来，随水波轻轻浮动
    for (const f of floaters) {
      if (f[3] !== 'f') continue;
      const [x, y, rx] = f, big = rx > 25;
      if (big) {
        const tone = hex(art.flowers.length ? art.flowers[0] : '#f6d7e2');
        for (let i = 0; i < 9; i++) { const a = i / 9 * TAU; ctx.beginPath(); ctx.ellipse(x + Math.cos(a) * rx * .42, y + Math.sin(a) * rx * .34, rx * .42, rx * .17, a, 0, TAU); ctx.fillStyle = rgba(shade(tone, .95 + (i % 2) * .12)); ctx.fill(); }
        ctx.beginPath(); ctx.arc(x, y, rx * .2, 0, TAU); ctx.fillStyle = 'rgba(240,200,84,.95)'; ctx.fill();
      } else drawSprite(ctx, flowers.length ? flowers[0] : leafSprite(hash(season) + 3, ['#f6d7e2'], ppu, 22), x, y, rnd() * TAU, .7 + rnd() * .5, .95);
    }

    // 7. 右上角的树冠：枝干只画在干地上，花叶簇按颜色被遮罩提取到水面之上
    if (canopy) {
      const poly = toDesign(canopy, k);
      const cx = DESIGN.width * .97, cy = DESIGN.height * .03;
      const [twigLayer, tctx] = newLayer(k), spots = [];
      tctx.lineCap = 'round';
      for (let i = 0; i < 7; i++) {
        const a = Math.PI * (.55 + i * .07) + (rnd() - .5) * .1, len = 420 + rnd() * 460;
        const x1 = cx + Math.cos(a) * len, y1 = cy + Math.sin(a) * len * .82, bx = cx + Math.cos(a) * len * .5 + (rnd() - .5) * 120, by = cy + Math.sin(a) * len * .4 - 50;
        // 由粗到细的两笔叠出枝干
        tctx.beginPath(); tctx.moveTo(cx + 40, cy - 30); tctx.quadraticCurveTo(bx, by, x1, y1);
        tctx.strokeStyle = art.twig; tctx.lineWidth = 17 - i * 1.5; tctx.stroke();
        tctx.beginPath(); tctx.moveTo(mix(cx + 40, bx, .5), mix(cy - 30, by, .5)); tctx.quadraticCurveTo(mix(bx, x1, .4), mix(by, y1, .4), x1, y1);
        tctx.lineWidth = 7; tctx.stroke();
        for (let s = .1; s < 1; s += .06) spots.push([mix(mix(cx + 40, bx, s), mix(bx, x1, s), s), mix(mix(cy - 30, by, s), mix(by, y1, s), s), s]);
      }
      stampDry(ctx, twigLayer, mask, k);
      for (const [x, y, s] of spots) {
        if (!inPoly(poly, x, y)) continue;
        for (let i = 0; i < 4; i++) drawSprite(ctx, clusters[Math.floor(rnd() * clusters.length)], x + (rnd() - .5) * 120, y + (rnd() - .5) * 100, rnd() * TAU, (.85 + rnd() * .9) * (1 - s * .3), .97);
      }
    }
    return out;
  }

  // 面板里的季节预览：按小尺寸拼一张，避免为预览生成整幅 4K
  function thumbnail(season, width = 480, height = 270) {
    const small = buildPond(season, { width: 960, height: 540 }), c = canvas(width, height);
    c.getContext('2d').drawImage(small, 0, 0, width, height);
    return c;
  }

  const api = { buildPond, thumbnail, stoneSprite, grassSprite, flowerSprite, leafSprite, clusterSprite, SEASON_ART, STONE_TONES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PondGen = api;
})(typeof window !== 'undefined' ? window : globalThis);
