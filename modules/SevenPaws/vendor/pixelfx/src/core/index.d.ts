export interface Frame { w: number; h: number; ox: number; oy: number; color: Uint32Array; light: Uint32Array }
export interface EffectModule { meta: { size: number[]; origin: number[]; duration: number; loop: boolean; fps: number }; [key: string]: unknown }
export interface Effect { readonly t: number; update(dt: number): void; draw(frame: Frame, layer?: string): void; done(): boolean; stop(): void }
export function createFrame(w: number, h: number, ox?: number, oy?: number): Frame;
export function clearFrame(frame: Frame): Frame;
export function createFx(module: EffectModule, options?: Record<string, unknown>): Effect;
export function composite(frame: Frame, output: Uint8ClampedArray, background?: null): void;
