import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadHandoverImage, revokeObjectUrlSafe } from '../src/handoverLite/imageLoader.ts';
import { prepareCastResident } from '../src/handoverLite/castResident.js';
import { prepareCastGuest } from '../src/handoverLite/castGuest.js';
import { prepareHead } from '../src/handoverLite/castHead.js';
import { expandCoat } from '../src/handoverLite/coatMotion.js';
import { registerGuestCoat } from '../src/handoverLite/guestCoatTurn.js';
import { installActors } from '../src/handoverLite/actors.js';
import { getCanvasPoolSize, releaseCanvasPool } from '../src/handoverLite/canvasPool.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const handoverDir = path.join(repoRoot, 'src', 'handoverLite');

function listHandoverSourceFiles() {
  const entries = fs
    .readdirSync(handoverDir)
    .filter((name) => /\.(js|ts)$/.test(name) && !name.endsWith('.d.ts'))
    .map((name) => path.join(handoverDir, name));
  entries.push(path.join(repoRoot, 'src', 'siameseHandover.ts'));
  return entries;
}

function makeFakeCanvasContext({ throwGetImageData = false } = {}) {
  const ops = [];
  const ctx = {
    canvas: null,
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    imageSmoothingQuality: 'low',
    fillStyle: '#000',
    save() { ops.push('save'); },
    restore() { ops.push('restore'); },
    translate() {},
    rotate() {},
    scale() {},
    transform() {},
    setTransform() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    closePath() {},
    rect() {},
    clip() {},
    fill() {},
    fillRect() {},
    clearRect() { ops.push('clearRect'); },
    drawImage() { ops.push('drawImage'); },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    createImageData(w, h) {
      return { width: w, height: h, data: new Uint8ClampedArray(Math.max(1, w * h * 4)) };
    },
    getImageData(x, y, w, h) {
      if (throwGetImageData) {
        const err = new Error('The operation is insecure.');
        err.name = 'SecurityError';
        throw err;
      }
      return { width: w, height: h, data: new Uint8ClampedArray(Math.max(1, w * h * 4)) };
    },
    putImageData() { ops.push('putImageData'); },
    _ops: ops,
  };
  return ctx;
}

function installFakeDom({ throwGetImageData = false } = {}) {
  const prevDocument = globalThis.document;
  const prevPath2D = globalThis.Path2D;
  const prevWarn = console.warn;
  const warnings = [];

  console.warn = (...args) => warnings.push(args.map(String).join(' '));
  globalThis.Path2D = class FakePath2D {
    moveTo() {}
    lineTo() {}
    bezierCurveTo() {}
    quadraticCurveTo() {}
    closePath() {}
  };
  const createdCanvases = [];
  globalThis.document = {
    createElement(tag) {
      if (tag !== 'canvas') throw new Error('Unexpected tag: ' + tag);
      const canvas = {
        width: 0,
        height: 0,
        _ctx: null,
        _ctxOptions: null,
        getContext(_kind, opts) {
          if (!this._ctx) {
            this._ctxOptions = opts ?? null;
            this._ctx = makeFakeCanvasContext({ throwGetImageData });
            this._ctx.canvas = this;
          }
          return this._ctx;
        },
      };
      createdCanvases.push(canvas);
      return canvas;
    },
  };

  return {
    warnings,
    createdCanvases,
    restore() {
      console.warn = prevWarn;
      globalThis.document = prevDocument;
      globalThis.Path2D = prevPath2D;
    },
  };
}

function loadRealJson(relPath) {
  const full = path.join(handoverDir, 'art', relPath);
  return Promise.resolve(JSON.parse(fs.readFileSync(full, 'utf8')));
}

function makeFakeArt(width = 1200, height = 900) {
  return { width, height, naturalWidth: width, naturalHeight: height };
}

test('#182 static audit: zero Safari 13-15 incompatible APIs in handoverLite and siameseHandover', () => {
  const forbidden = [
    ['Object.hasOwn', /\bObject\.hasOwn\b/],
    ['.at(', /\.at\s*\(/],
    ['Array.prototype.findLast', /\.findLast(Index)?\s*\(/],
    ['Array immutable copy methods', /\.(toSorted|toReversed|toSpliced)\s*\(/],
    ['Array.prototype.with', /\.with\s*\(/],
    ['Object/Map.groupBy', /\.groupBy\s*\(/],
    ['Promise.any', /\bPromise\.any\b/],
    ['Promise.withResolvers', /\bPromise\.withResolvers\b/],
    ['String.prototype.replaceAll', /\.replaceAll\s*\(/],
    ['structuredClone', /\bstructuredClone\b/],
    ['crypto.randomUUID', /\.randomUUID\b/],
    ['AbortSignal.timeout/any', /\bAbortSignal\.(timeout|any)\b/],
    ['OffscreenCanvas', /\bOffscreenCanvas\b/],
    ['createImageBitmap', /\bcreateImageBitmap\b/],
    ['ctx.roundRect', /\.roundRect\s*\(/],
    ['ctx.reset', /\.reset\s*\(/],
    ['RegExp lookbehind', /\(\?<[=!]/],
  ];

  const violations = [];
  for (const filePath of listHandoverSourceFiles()) {
    const rel = path.relative(repoRoot, filePath);
    const src = fs.readFileSync(filePath, 'utf8');
    const lines = src.split(/\r?\n/);
    for (const [label, re] of forbidden) {
      lines.forEach((line, idx) => {
        if (re.test(line)) {
          violations.push(`${rel}:${idx + 1} uses unsupported API [${label}]: ${line.trim()}`);
        }
      });
    }
    if (!rel.endsWith('imageLoader.ts')) {
      lines.forEach((line, idx) => {
        if (/\.decode\s*\(/.test(line)) {
          violations.push(`${rel}:${idx + 1} calls bare .decode() outside imageLoader.ts`);
        }
      });
    }
  }
  assert.deepEqual(violations, []);

  // Verify siameseHandover.ts logs prepare errors instead of bare `catch {}`
  const siameseSrc = fs.readFileSync(path.join(repoRoot, 'src', 'siameseHandover.ts'), 'utf8');
  assert.equal(/catch\s*\{/.test(siameseSrc), false, 'siameseHandover.ts must not swallow errors in bare catch {}');
  assert.match(siameseSrc, /console\.warn\('\[KuroCat\] CastHandover prepare failed:'/);
});

test('#182 imageLoader: fetches via blob URL, infers webp MIME, and revokes immediately after decode()', async () => {
  const prevFetch = globalThis.fetch;
  const prevImage = globalThis.Image;
  const prevCreateObjectURL = URL.createObjectURL;
  const prevRevokeObjectURL = URL.revokeObjectURL;

  const created = [];
  const revoked = [];
  let seenBlobType = '';
  let loadedSrc = '';

  try {
    globalThis.fetch = async (url) => {
      assert.equal(url, '/assets/black.webp');
      return {
        ok: true,
        status: 200,
        async blob() {
          return new Blob([new Uint8Array([82, 73, 70, 70])], { type: 'application/octet-stream' });
        },
      };
    };
    URL.createObjectURL = (blob) => {
      seenBlobType = blob.type;
      const objUrl = `blob:tauri://localhost/fake-${created.length + 1}`;
      created.push(objUrl);
      return objUrl;
    };
    URL.revokeObjectURL = (objUrl) => {
      revoked.push(objUrl);
    };
    globalThis.Image = class FakeImage {
      constructor() {
        this.naturalWidth = 0;
        this.naturalHeight = 0;
        this.complete = false;
      }
      set src(value) {
        loadedSrc = value;
        queueMicrotask(() => {
          this.naturalWidth = 512;
          this.naturalHeight = 512;
          this.complete = true;
          this.onload?.();
        });
      }
      decode() {
        return Promise.resolve();
      }
    };

    const retained = [];
    const img = await loadHandoverImage('seats/black.webp', '/assets/black.webp', (u) => retained.push(u));
    assert.equal(img.naturalWidth, 512);
    assert.equal(seenBlobType, 'image/webp');
    assert.ok(loadedSrc.startsWith('blob:tauri://localhost/'));
    assert.deepEqual(retained, []);
    assert.deepEqual(revoked, created);
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.Image = prevImage;
    URL.createObjectURL = prevCreateObjectURL;
    URL.revokeObjectURL = prevRevokeObjectURL;
  }
});

test('#182 imageLoader: macOS 12 WKWebView decode() EncodingError still resolves cleanly without leaking blob URLs', async () => {
  const prevFetch = globalThis.fetch;
  const prevImage = globalThis.Image;
  const prevCreateObjectURL = URL.createObjectURL;
  const prevRevokeObjectURL = URL.revokeObjectURL;

  const created = [];
  const revoked = [];
  const retained = [];

  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async blob() {
        return new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/webp' });
      },
    });
    URL.createObjectURL = () => {
      const objUrl = `blob:tauri://localhost/decode-err-${created.length + 1}`;
      created.push(objUrl);
      return objUrl;
    };
    URL.revokeObjectURL = (objUrl) => revoked.push(objUrl);
    globalThis.Image = class FakeDecodeErrorImage {
      constructor() {
        this.naturalWidth = 0;
        this.naturalHeight = 0;
        this.complete = false;
      }
      set src(_value) {
        queueMicrotask(() => {
          this.naturalWidth = 640;
          this.naturalHeight = 480;
          this.complete = true;
          this.onload?.();
        });
      }
      decode() {
        const err = new Error('The source image cannot be decoded.');
        err.name = 'EncodingError';
        return Promise.reject(err);
      }
    };

    const img = await loadHandoverImage('cast-resident/black.webp', '/assets/black.webp', (u) => retained.push(u));
    assert.equal(img.naturalWidth, 640);
    // Retained while cache is warm so lazy-decoding WebKit keeps the blob URL valid
    assert.deepEqual(retained, created);
    assert.deepEqual(revoked, []);

    // Flushing warm cache revokes every retained object URL
    for (const u of retained) revokeObjectUrlSafe(u);
    assert.deepEqual(revoked, created);
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.Image = prevImage;
    URL.createObjectURL = prevCreateObjectURL;
    URL.revokeObjectURL = prevRevokeObjectURL;
  }
});

test('#182 imageLoader: falls back to direct crossOrigin=anonymous and bare <img> when fetch fails (e.g. file://)', async () => {
  const prevFetch = globalThis.fetch;
  const prevImage = globalThis.Image;
  const prevCreateObjectURL = URL.createObjectURL;
  const prevRevokeObjectURL = URL.revokeObjectURL;

  const attempts = [];
  const revoked = [];

  try {
    globalThis.fetch = async () => {
      throw new TypeError('Failed to fetch file:// URL');
    };
    URL.createObjectURL = () => {
      throw new Error('Should not be called when fetch fails');
    };
    URL.revokeObjectURL = (u) => revoked.push(u);
    globalThis.Image = class FakeFallbackImage {
      constructor() {
        this.crossOrigin = undefined;
        this.naturalWidth = 0;
        this.naturalHeight = 0;
        this.complete = false;
      }
      set src(value) {
        attempts.push({ src: value, crossOrigin: this.crossOrigin });
        queueMicrotask(() => {
          if (this.crossOrigin === 'anonymous') {
            this.onerror?.();
            return;
          }
          this.naturalWidth = 300;
          this.naturalHeight = 200;
          this.complete = true;
          this.onload?.();
        });
      }
      decode() {
        return Promise.resolve();
      }
    };

    const img = await loadHandoverImage('seats/tuxedo.webp', 'file:///app/assets/tuxedo.webp');
    assert.equal(img.naturalWidth, 300);
    assert.deepEqual(attempts, [
      { src: 'file:///app/assets/tuxedo.webp', crossOrigin: 'anonymous' },
      { src: 'file:///app/assets/tuxedo.webp', crossOrigin: undefined },
    ]);
    assert.deepEqual(revoked, []);
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.Image = prevImage;
    URL.createObjectURL = prevCreateObjectURL;
    URL.revokeObjectURL = prevRevokeObjectURL;
  }
});

test('#182 imageLoader: revokes blob URL immediately when blob image load fails or decodes to 0x0', async () => {
  const prevFetch = globalThis.fetch;
  const prevImage = globalThis.Image;
  const prevCreateObjectURL = URL.createObjectURL;
  const prevRevokeObjectURL = URL.revokeObjectURL;

  const created = [];
  const revoked = [];

  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async blob() {
        return new Blob([new Uint8Array([0, 0])], { type: 'image/webp' });
      },
    });
    URL.createObjectURL = () => {
      const objUrl = `blob:tauri://localhost/broken-${created.length + 1}`;
      created.push(objUrl);
      return objUrl;
    };
    URL.revokeObjectURL = (u) => revoked.push(u);
    globalThis.Image = class FakeBrokenImage {
      constructor() {
        this.naturalWidth = 0;
        this.naturalHeight = 0;
        this.complete = false;
      }
      set src(_value) {
        queueMicrotask(() => {
          this.onerror?.();
        });
      }
    };

    await assert.rejects(
      () => loadHandoverImage('seats/broken.webp', '/assets/broken.webp'),
      /Failed to load handover image/,
    );
    assert.deepEqual(revoked, created);
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.Image = prevImage;
    URL.createObjectURL = prevCreateObjectURL;
    URL.revokeObjectURL = prevRevokeObjectURL;
  }
});

test('#182 castResident: works without Object.hasOwn (Safari < 15.4) and survives SecurityError getImageData', async () => {
  const env = installFakeDom({ throwGetImageData: true });
  const origHasOwnDesc = Object.getOwnPropertyDescriptor(Object, 'hasOwn');
  try {
    delete Object.hasOwn;
    assert.equal(Object.hasOwn, undefined);

    const nativeBody = makeFakeArt(821, 561);
    const drawBlack = await prepareCastResident(
      'black',
      async () => makeFakeArt(1193, 559),
      loadRealJson,
      nativeBody,
    );
    const drawCtx = makeFakeCanvasContext({ throwGetImageData: true });
    assert.equal(drawBlack(drawCtx, 0.4).pose, 'seated');
    assert.equal(drawBlack(drawCtx, 0.8).pose, 'startle');
    assert.equal(drawBlack(drawCtx, 1.2).pose, 'arch');
    assert.equal(drawBlack(drawCtx, 2.2).pose, 'retreat');
    assert.equal(drawBlack(drawCtx, 4.9).pose, 'offstage');

    const drawOrange = await prepareCastResident(
      'orange-tabby',
      async () => makeFakeArt(1194, 574),
      loadRealJson,
      nativeBody,
    );
    assert.equal(drawOrange(drawCtx, 1.0).pose, 'arch');

    // Unknown id must still reject cleanly without Object.hasOwn
    await assert.rejects(
      () => prepareCastResident('dafeiyu', async () => makeFakeArt(), loadRealJson, nativeBody),
      /Unknown resident dafeiyu/,
    );

    assert.ok(env.warnings.some((w) => w.includes('prepareHeldPose getImageData fallback')));
    assert.ok(env.warnings.some((w) => w.includes('matchBlackCoat getImageData fallback')));
  } finally {
    if (origHasOwnDesc) Object.defineProperty(Object, 'hasOwn', origHasOwnDesc);
    env.restore();
  }
});

test('#182 guest pipeline: castHead, coatMotion, guestCoatTurn, and actors makeThroat survive SecurityError getImageData', async () => {
  const env = installFakeDom({ throwGetImageData: true });
  try {
    const head = await prepareHead('orange-tabby', async () => makeFakeArt(819, 717), loadRealJson);
    assert.ok(head.atlas);
    assert.ok(Array.isArray(head.views) && head.views.length > 0);

    const orangeLayout = await loadRealJson('cast-guest/orange-tabby/coat.json');
    const expanded = await expandCoat(orangeLayout, makeFakeArt(1536, 478), makeFakeArt(1536, 1200));
    assert.ok(expanded.width > 0 && expanded.height > 0);

    const motion = await loadRealJson('guest-part/motion.json');
    const mesh = await loadRealJson('cast-guest/seat-warp.json');
    const paint = Array.from(atob(orangeLayout.poses), (ch) => ch.charCodeAt(0));
    const rects = orangeLayout.rects.slice();
    const registered = await registerGuestCoat(
      expanded,
      rects,
      paint,
      motion,
      mesh,
      makeFakeArt(821, 561),
    );
    assert.ok(registered.width >= 1024 && registered.height > 0);

    const actors = installActors(
      async (p) => {
        if (p === 'guest-part/face.webp') return makeFakeArt(744, 651);
        if (p === 'guest-part/neck.webp') return makeFakeArt(372, 325);
        if (p === 'guest-part/lighting.webp') return makeFakeArt(660, 624);
        if (p === 'guest-part/lids.webp') return makeFakeArt(208, 115);
        return makeFakeArt(821, 561);
      },
      loadRealJson,
    );
    await actors.prepareGuest();
    const drawCtx = makeFakeCanvasContext({ throwGetImageData: true });
    assert.equal(actors.drawGuest(drawCtx, 0.5).pose, 'reach');
    assert.equal(actors.drawGuest(drawCtx, 1.5).pose, 'arch');
    assert.equal(actors.drawGuest(drawCtx, 4.9).pose, 'native');

    assert.ok(env.warnings.some((w) => w.includes('prepareHead getImageData fallback')));
    assert.ok(env.warnings.some((w) => w.includes('expandCoat getImageData fallback')));
    assert.ok(env.warnings.some((w) => w.includes('registerGuestCoat getImageData fallback')));
    assert.ok(env.warnings.some((w) => w.includes('makeThroat getImageData fallback')));
  } finally {
    env.restore();
  }
});

test('handover memory optimization: compact non-readback guest atlas, single throat atlas, and full 1x1 disposal', async () => {
  const env = installFakeDom({ throwGetImageData: false });
  try {
    const nativeBody = makeFakeArt(821, 561);
    const drawGuest = await prepareCastGuest(
      'orange-tabby',
      async (p) => {
        if (p.endsWith('coat.webp')) return makeFakeArt(1536, 1200);
        if (p.endsWith('coat-keys.webp')) return makeFakeArt(1536, 478);
        if (p.endsWith('face.webp')) return makeFakeArt(784, 586);
        if (p.endsWith('head-coverage.webp')) return makeFakeArt(819, 717);
        if (p.endsWith('neck.webp')) return makeFakeArt(409, 358);
        if (p.endsWith('eyes.webp')) return makeFakeArt(354, 144);
        return makeFakeArt(821, 561);
      },
      loadRealJson,
      nativeBody,
      nativeBody,
    );

    const drawCtx = makeFakeCanvasContext({ throwGetImageData: false });
    // Drive full guest timeline including walk, reach, arch, settle dissolve, and final seated pose
    for (const t of [0.1, 0.5, 1.0, 2.0, 3.5, 4.75, 4.95]) {
      drawGuest(drawCtx, t);
    }

    // Must never create 91 individual throat canvases; total created canvases stays small (<= 16)
    assert.ok(
      env.createdCanvases.length <= 16,
      `Expected <= 16 canvases for full colored guest, got ${env.createdCanvases.length}`,
    );

    // None of the live large canvases (> 512px) should retain willReadFrequently: true
    const liveReadbackLarge = env.createdCanvases.filter(
      (c) => c.width > 512 && c.height > 512 && c._ctxOptions?.willReadFrequently === true,
    );
    assert.deepEqual(liveReadbackLarge, []);

    // Compact guest coat atlas must be substantially shorter than legacy 2875px uncompacted layout
    const maxLiveHeight = Math.max(...env.createdCanvases.map((c) => c.height));
    assert.ok(maxLiveHeight < 2500, `Expected compact guest atlas height < 2500, got ${maxLiveHeight}`);

    // Disposing the guest + idle pool release must shrink every single canvas down to 1x1
    drawGuest.dispose();
    releaseCanvasPool();
    assert.equal(getCanvasPoolSize(), 0);
    const unshrunkGuest = env.createdCanvases.filter((c) => c.width > 1 || c.height > 1);
    assert.deepEqual(unshrunkGuest, []);

    // Also verify castResident (black) shrinks temporary coatImage immediately and disposes cleanly
    const beforeResident = env.createdCanvases.length;
    const drawBlackRes = await prepareCastResident(
      'black',
      async () => makeFakeArt(1193, 559),
      loadRealJson,
      nativeBody,
    );
    drawBlackRes(drawCtx, 0.8);
    drawBlackRes(drawCtx, 2.0);
    const residentCanvases = env.createdCanvases.slice(beforeResident);
    const liveResReadbackLarge = residentCanvases.filter(
      (c) => c.width > 512 && c.height > 512 && c._ctxOptions?.willReadFrequently === true,
    );
    assert.deepEqual(liveResReadbackLarge, []);
    drawBlackRes.dispose();
    releaseCanvasPool();
    assert.equal(getCanvasPoolSize(), 0);
    const unshrunkResident = residentCanvases.filter((c) => c.width > 1 || c.height > 1);
    assert.deepEqual(unshrunkResident, []);
  } finally {
    releaseCanvasPool();
    env.restore();
  }
});

test('handover rapid consecutive switches: O(1) GPU canvas pool reuse, abort cancellation, and zero growth across 10 switches', async () => {
  const env = installFakeDom({ throwGetImageData: false });
  try {
    const nativeBody = makeFakeArt(821, 561);
    const drawCtx = makeFakeCanvasContext({ throwGetImageData: false });
    const fakeArt = async (p) => {
      if (p.endsWith('coat.webp')) return makeFakeArt(1536, 1328);
      if (p.endsWith('coat-keys.webp')) return makeFakeArt(1536, 490);
      if (p.endsWith('face.webp')) return makeFakeArt(784, 586);
      if (p.endsWith('head-coverage.webp')) return makeFakeArt(819, 717);
      if (p.endsWith('neck.webp')) return makeFakeArt(409, 358);
      if (p.endsWith('eyes.webp')) return makeFakeArt(354, 144);
      return makeFakeArt(821, 561);
    };

    // 1) Cancellation check: cancelled prepare aborts immediately without allocating GPU canvases
    const abortedGuest = await prepareCastGuest('calico', fakeArt, loadRealJson, nativeBody, nativeBody, () => true);
    assert.equal(abortedGuest, null);
    const abortedRes = await prepareCastResident('black', fakeArt, loadRealJson, nativeBody, () => true);
    assert.equal(abortedRes, null);
    assert.equal(getCanvasPoolSize(), 0);

    // 2) Rapidly cycle through all 5 colored guests twice (10 switches total)
    const sequence = [
      'calico', 'orange-tabby', 'tuxedo', 'ragdoll', 'siamese',
      'calico', 'orange-tabby', 'tuxedo', 'ragdoll', 'siamese',
    ];
    let afterFirstPassGpuCanvases = 0;
    for (let i = 0; i < sequence.length; i++) {
      const id = sequence[i];
      const draw = await prepareCastGuest(id, fakeArt, loadRealJson, nativeBody, nativeBody);
      assert.ok(draw);
      draw(drawCtx, 0.5);
      draw(drawCtx, 2.0);
      draw(drawCtx, 4.75);
      draw.dispose();
      // Count non-readback (GPU-backed) canvases created so far
      const gpuCount = env.createdCanvases.filter((c) => c._ctxOptions?.willReadFrequently !== true).length;
      if (i === 0) {
        afterFirstPassGpuCanvases = gpuCount;
      } else {
        // After the first switch warms the fixed pool, subsequent switches create ZERO new GPU canvases!
        assert.equal(
          gpuCount,
          afterFirstPassGpuCanvases,
          `Switch #${i + 1} (${id}) unexpectedly allocated new GPU canvases (${gpuCount} vs ${afterFirstPassGpuCanvases})`,
        );
      }
    }

    // Idle flush shrinks 100% of pooled + temporary canvases to 1x1
    releaseCanvasPool();
    assert.equal(getCanvasPoolSize(), 0);
    const leaked = env.createdCanvases.filter((c) => c.width > 1 || c.height > 1);
    assert.deepEqual(leaked, []);
  } finally {
    releaseCanvasPool();
    env.restore();
  }
});
