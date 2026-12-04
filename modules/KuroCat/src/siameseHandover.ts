import * as THREE from 'three';
import type { ActorScene } from './handoverLite/scene';
import type { CastAccessorySettings } from './handoverLite/accessories';
import { castDuration as duration, type CastId } from './handoverLite/cast';

// The offline capture uses a 1024×768 reference camera and a stationary
// stage. Its ground anchor is the midpoint of the seated cat's hind paws.
const referenceDistance = 8.1;
const elevation = 24.5 * Math.PI / 180;
const referencePixel = 2 * referenceDistance * Math.tan(11 * Math.PI / 180) / 768;
export const handoverStageUnit = referencePixel * 474 / 318;
// Generous cold-start budget for older dual-core Intel Macs (e.g. Broadwell i5-5350U)
// interleaving WebP fetch/decode + Canvas2D coat prep with live 3D WebGL frames.
const PREPARE_TIMEOUT_MS = 15_000;

/** Original hind-paw midpoint in the capture-facing plane, including its depth. */
export function nativeHandoverGround(anchor: THREE.Vector3, orientation: THREE.Quaternion, out: THREE.Vector3): THREE.Vector3 {
  return out.set((502.57 - 512) * referencePixel, (384 - 560) * referencePixel, 0).applyQuaternion(orientation).add(anchor);
}

type PlaybackState = 'pending' | 'playing' | 'failed' | 'ended';

type ActorLayerHandle = {
  widthPx: number;
  heightPx: number;
  plane: THREE.Mesh;
  ctx: CanvasRenderingContext2D;
  clear(): void;
  refresh(): void;
  destroy(): void;
};

let sharedActorLayer: ActorLayerHandle | null = null;

/** Disposes the reusable handover CanvasTexture & plane (called on 6s idle flush or 3D engine teardown). */
export function disposeSharedActorLayer(): void {
  if (!sharedActorLayer) return;
  const old = sharedActorLayer;
  sharedActorLayer = null;
  old.plane.removeFromParent();
  old.destroy();
}

/** Both cats share one pooled transparent CanvasTexture registered to the original seated pose. */
function acquireActorLayer(resolution: number): ActorLayerHandle {
  const width = 1536, height = 592;
  const targetW = Math.max(1, Math.ceil(width * resolution));
  const targetH = Math.max(1, Math.ceil(height * resolution));
  if (sharedActorLayer && sharedActorLayer.widthPx === targetW && sharedActorLayer.heightPx === targetH) {
    sharedActorLayer.plane.removeFromParent();
    sharedActorLayer.clear();
    return sharedActorLayer;
  }
  disposeSharedActorLayer();
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');
  const sx = canvas.width / width, sy = canvas.height / height;
  ctx.setTransform(sx, 0, 0, sy, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(width * referencePixel, height * referencePixel),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, toneMapped: false }),
  );
  plane.position.set((width / 2 - 502.57) * referencePixel,
    (560 - height / 2) * referencePixel, 0);
  sharedActorLayer = {
    widthPx: targetW,
    heightPx: targetH,
    plane,
    ctx,
    clear() {
      ctx.setTransform(sx, 0, 0, sy, 0, 0);
      ctx.clearRect(0, 0, width, height);
    },
    refresh() { texture.needsUpdate = true; },
    destroy() {
      texture.dispose();
      plane.geometry.dispose();
      (plane.material as THREE.Material).dispose();
      canvas.width = canvas.height = 1;
    },
  };
  return sharedActorLayer;
}

/** Paint the two actors into the existing scene; the desk and its input handlers stay live. */
export class CastHandover {
  public readonly mesh = new THREE.Group();
  public state: PlaybackState = 'pending';
  private readonly requestedAt = performance.now();
  private cats?: ActorLayerHandle;
  private actorScene?: ActorScene;
  private startedAt?: number;
  private startOffset = 0;
  private drawnTime = 0;
  private lastFrame = -1;
  private disposed = false;

  public constructor(anchor: THREE.Vector3, from: CastId, to: CastId, pixelsPerWorldUnit: () => number,
    prepareStage?: (player: CastHandover) => Promise<boolean | 'narrow'>, accessories?: () => CastAccessorySettings,
    onCacheFlushed?: () => void, onPrepareTrim?: () => void, onReady?: () => void) {
    this.mesh.visible = false;
    this.mesh.rotation.x = -elevation;
    nativeHandoverGround(anchor, this.mesh.quaternion, this.mesh.position);
    void this.prepare(from, to, pixelsPerWorldUnit, prepareStage, accessories, onCacheFlushed, onPrepareTrim, onReady);
  }

  private async prepare(from: CastId, to: CastId, pixelsPerWorldUnit: () => number,
    prepareStage?: (player: CastHandover) => Promise<boolean | 'narrow'>, accessories?: () => CastAccessorySettings,
    onCacheFlushed?: () => void, onPrepareTrim?: () => void, onReady?: () => void): Promise<void> {
    try {
      const {
        HandoverCancelledError,
        prepareActorScene,
        setHandoverActorLayerFlushHandler,
        setHandoverCacheFlushedHandler,
        setHandoverPrepareTrimHandler,
      } = await import('./handoverLite/scene');
      setHandoverActorLayerFlushHandler(disposeSharedActorLayer);
      if (onCacheFlushed) setHandoverCacheFlushedHandler(onCacheFlushed);
      if (onPrepareTrim) setHandoverPrepareTrimHandler(onPrepareTrim);
      const isCancelled = () => this.disposed || this.state !== 'pending';
      if (isCancelled()) return;
      let scene: ActorScene;
      try {
        scene = await prepareActorScene(from, to, accessories, isCancelled);
      } catch (err) {
        if (err instanceof HandoverCancelledError || isCancelled()) return;
        throw err;
      }
      if (isCancelled()) {
        scene.dispose();
        return;
      }
      let hasWideStage = false;
      if (prepareStage) {
        const stageResult = await prepareStage(this);
        if (isCancelled()) {
          scene.dispose();
          return;
        }
        if (!stageResult) {
          scene.dispose();
          throw new Error('Stage unavailable');
        }
        hasWideStage = stageResult === true;
      }
      if (isCancelled()) {
        scene.dispose();
        return;
      }
      // Without right-hand stage extension (e.g. cat parked near right edge or unexpanded window),
      // t = 0..0.38s happens completely offscreen to the right while the seated cat sits frozen.
      // Start right as the incoming paw reaches the visible frame edge so switching feels snappy.
      this.startOffset = hasWideStage ? 0 : 0.36;
      // Match actual screen pixel density down to 0.5x on compact pet windows (halves Canvas2D
      // fill cost and WebGL texImage2D upload bandwidth on macOS/integrated GPUs with zero blur).
      const rawResolution = referencePixel * pixelsPerWorldUnit();
      const resolution = Number.isFinite(rawResolution)
        ? THREE.MathUtils.clamp(rawResolution, .5, 1.0)
        : 0.75;
      this.cats = acquireActorLayer(resolution);
      this.mesh.add(this.cats.plane);
      this.actorScene = scene;
      onReady?.();
    } catch (err) {
      if (this.disposed) return;
      console.warn('[KuroCat] CastHandover prepare failed:', err);
      this.state = 'failed';
      onReady?.();
    }
  }

  public get currentTime(): number { return this.drawnTime; }

  public get isReady(): boolean {
    return Boolean(this.actorScene && this.cats) || this.state !== 'pending';
  }

  public poll(targetFps = 50): PlaybackState {
    if (this.disposed || this.state === 'failed' || this.state === 'ended') return this.state;
    if (!this.actorScene || !this.cats) {
      if (performance.now() - this.requestedAt > PREPARE_TIMEOUT_MS) {
        console.warn('[KuroCat] CastHandover prepare timed out after', PREPARE_TIMEOUT_MS, 'ms');
        this.state = 'failed';
      }
      return this.state;
    }
    const now = performance.now();
    this.startedAt ??= now;
    const time = this.startOffset + (now - this.startedAt) / 1000;
    if (time >= duration) { this.state = 'ended'; this.drawnTime = duration; return this.state; }
    const fps = targetFps <= 30 ? 30 : 50;
    const frame = Math.floor(time * fps);
    if (frame !== this.lastFrame) {
      this.lastFrame = frame;
      this.drawnTime = frame / fps;
      try {
        this.cats.clear();
        this.actorScene.paintCats(this.cats.ctx, this.drawnTime);
        this.cats.refresh();
      } catch (err) {
        console.warn('[KuroCat] CastHandover frame paint failed:', err);
        this.state = 'failed';
        return this.state;
      }
      // Incrementally warm upcoming poses & seat-warp frames during playback idle slack.
      try {
        this.actorScene.pumpWarmup?.(4);
      } catch (err) {
        console.warn('[KuroCat] CastHandover warmup failed:', err);
      }
    } else {
      try {
        this.actorScene.pumpWarmup?.(6);
      } catch (err) {
        console.warn('[KuroCat] CastHandover warmup failed:', err);
      }
    }
    this.state = 'playing';
    return this.state;
  }

  public dispose(): void {
    this.disposed = true;
    this.mesh.removeFromParent();
    this.mesh.clear();
    if (this.cats) {
      this.cats.plane.removeFromParent();
      this.cats.clear();
      this.cats = undefined;
    }
    this.actorScene?.dispose();
    this.actorScene = undefined;
  }
}
