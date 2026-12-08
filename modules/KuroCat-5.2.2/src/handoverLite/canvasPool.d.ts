export type HandoverCanvasRole =
  | 'guest-coat'
  | 'guest-head'
  | 'guest-head-strip'
  | 'guest-expand-scratch'
  | 'expand-key-read'
  | 'expand-patch-read'
  | 'throat-atlas'
  | 'resident-sheet'
  | 'resident-fur'
  | 'resident-held'
  | 'resident-turn'
  | 'seat-body-0'
  | 'seat-rest-0'
  | 'seat-body-1'
  | 'seat-rest-1'
  | 'actor-plate'
  | 'actor-overlap'
  | 'actor-seat-photo'
  | 'actor-seat-mix'
  | 'actor-neck-sample';

export function acquirePooledCanvas(
  role: HandoverCanvasRole,
  minWidth: number,
  minHeight: number,
  readFrequently?: boolean,
  clear?: boolean,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };

export function acquireScratchTile(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): ImageData;

export function acquireExpandRowScratch(width: number): {
  xBase: Float32Array;
  xMix: Float32Array;
  xCell: Uint8Array;
};

export function acquireProjectRowScratch(width: number): {
  xBase: Float32Array;
  xFx: Float32Array;
  xCell: Uint8Array;
};

export function isPooledCanvas(el: unknown): boolean;

export function releaseCanvasPool(): void;

export function getCanvasPoolSize(): number;
