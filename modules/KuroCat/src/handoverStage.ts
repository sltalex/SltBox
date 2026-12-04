export interface HandoverStageGeometry {
  baseWidth: number;
  baseHeight: number;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
}

export interface HandoverStageHost {
  begin(id: number): Promise<HandoverStageGeometry>;
  end(id: number): Promise<void>;
  /** Called once the stage finishes restoring (or aborts) so host CSS vars clear after shrink (#210). */
  onSettled?(): void;
}

let lastStageId = 0;

/** Keeps a pet's normal client coordinates valid through asynchronous native resizes. */
export class HandoverStage {
  private active: {
    id: number;
    geometry: HandoverStageGeometry;
    closing: boolean;
    ready: boolean;
    beginPromise?: Promise<boolean>;
  } | null = null;

  constructor(
    private readonly host: HandoverStageHost,
    private readonly canvas: HTMLCanvasElement,
    private readonly onGeometry: (geometry: HandoverStageGeometry | null) => void,
  ) {}

  public get geometry(): HandoverStageGeometry | null {
    return this.active?.geometry ?? null;
  }

  public owns(id: number): boolean {
    return this.active?.id === id && !this.active.closing;
  }

  public async begin(): Promise<boolean> {
    // Reuse an already-expanded (or currently expanding) stage across rapid consecutive
    // cat switches so Win32 window resize + DXGI SwapChain reallocation never thrash.
    if (this.active && !this.active.closing) {
      if (this.active.ready) return true;
      if (this.active.beginPromise) return this.active.beginPromise;
    }
    const previous = this.geometry;
    const rect = this.canvas.getBoundingClientRect();
    const width = previous?.baseWidth ?? rect.width;
    const height = previous?.baseHeight ?? rect.height;
    const id = lastStageId = Math.max(Date.now() * 1000, lastStageId + 1);
    const stage: NonNullable<HandoverStage['active']> = this.active = {
      id, closing: false, ready: false,
      geometry: { baseWidth: width, baseHeight: height, width, height, offsetX: 0, offsetY: 0 },
    };
    this.onGeometry(stage.geometry);
    const task = (async () => {
      try {
        const geometry = await this.host.begin(id);
        if (!this.owns(id)) return false;
        if (!geometry || ![geometry.baseWidth, geometry.baseHeight, geometry.width, geometry.height].every(n => Number.isFinite(n) && n > 0) ||
            !Number.isFinite(geometry.offsetX) || !Number.isFinite(geometry.offsetY)) throw new Error('Invalid stage geometry');
        stage.geometry = geometry;
        this.onGeometry(geometry);
        // Native IPC can resolve before the webview has applied its new client area.
        // On Linux X11/WebKitGTK, WM configure + layout commit can take >480ms or clamp width by a few pixels.
        let lastSeenW = -1;
        let stableTicks = 0;
        for (let i = 0; i < 50 && this.owns(id); i++) {
          const bounds = this.canvas.getBoundingClientRect();
          if (Math.abs(bounds.width - geometry.width) <= 2 && Math.abs(bounds.height - geometry.height) <= 2) {
            stage.ready = true;
            return true;
          }
          if (
            geometry.width > geometry.baseWidth + 80 &&
            bounds.width >= geometry.baseWidth + 80 &&
            Math.abs(bounds.height - geometry.height) <= 2
          ) {
            if (Math.abs(bounds.width - lastSeenW) <= 1) {
              stableTicks++;
            } else {
              lastSeenW = bounds.width;
              stableTicks = 1;
            }
            if (i >= 6 && stableTicks >= 3) {
              const adopted: HandoverStageGeometry = {
                ...geometry,
                width: bounds.width,
                height: bounds.height,
              };
              stage.geometry = adopted;
              this.onGeometry(adopted);
              stage.ready = true;
              return true;
            }
          } else {
            lastSeenW = bounds.width;
            stableTicks = 0;
          }
          await new Promise<void>(resolve => window.setTimeout(resolve, 16));
        }
      } catch {
        // Continue the choreography in the original window if expansion was refused.
      }
      if (this.owns(id)) await this.end();
      return false;
    })();
    stage.beginPromise = task;
    return task;
  }

  public async end(): Promise<void> {
    const stage = this.active;
    if (!stage || stage.closing) return;
    stage.closing = true;
    try {
      await this.host.end(stage.id);
      // Keep the original framing while the wide window shrinks back to baseWidth (#210).
      // Do NOT break merely because rect.width != g.width: intermediate Wayland/KWin resize
      // frames or WM-clamped expansion widths are still wider than baseWidth.
      for (let i = 0; i < 40 && this.active === stage; i++) {
        const rect = this.canvas.getBoundingClientRect();
        const g = stage.geometry;
        if (Math.abs(rect.width - g.baseWidth) <= 2) break;
        await new Promise<void>(resolve => window.setTimeout(resolve, 16));
      }
    } catch {
      // The desktop window may already have been destroyed.
    } finally {
      if (this.active === stage) {
        this.active = null;
        this.host.onSettled?.();
        this.onGeometry(null);
      }
    }
  }
}
