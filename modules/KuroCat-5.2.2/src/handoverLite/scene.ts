import { installActors } from './actors.js';
import { castContact, type CastId } from './cast';
import { prepareSeat } from './seated';
import { prepareAccessories, type AccessoryHead, type CastAccessorySettings } from './accessories';
import { loadHandoverImage, revokeObjectUrlSafe } from './imageLoader';
import { isPooledCanvas, releaseCanvasPool } from './canvasPool.js';

export class HandoverCancelledError extends Error {
  constructor() {
    super('Handover preparation cancelled');
    this.name = 'HandoverCancelledError';
  }
}

export interface ActorScene {
  drawResident(ctx: CanvasRenderingContext2D, seconds: number): unknown;
  drawGuest(ctx: CanvasRenderingContext2D, seconds: number): unknown;
  paintCats(ctx: CanvasRenderingContext2D, seconds: number): void;
  pumpWarmup?(budgetMs: number): void;
  dispose(): void;
}

const urls = import.meta.glob<string>('./art/**/*.{webp,json,png}', {
  eager: true, import: 'default', query: '?url',
});

function url(name: string) {
  const asset = urls['./art/' + name];
  if (!asset) throw new Error('Missing handover asset ' + name);
  return asset;
}

type DrawActorFn = ((
  ctx: CanvasRenderingContext2D,
  seconds: number,
  behind?: (head: AccessoryHead) => void,
) => { pose: string; head?: AccessoryHead } | undefined) & {
  dispose?: () => void;
  pump?: (budgetMs: number) => void;
  isComplete?: () => boolean;
};

type PreparedSeat = Awaited<ReturnType<typeof prepareSeat>>;
type DrawGearFn = Awaited<ReturnType<typeof prepareAccessories>>;

// Short-lived LRU warm cache backed by fixed-slot reusable canvases:
// - Consecutive clicks reuse the exact same GPU canvas slots (O(1) gpu-process memory).
// - After 6s idle, `flushHandoverWarmCache()` shrinks every pooled canvas to 1x1,
//   releases all decoded bitmaps, and signals the host to trim the OS working set.
const WARM_IDLE_TTL_MS = 6_000;
const MAX_WARM_RESIDENTS = 1;
const MAX_WARM_GUESTS = 1;
const MAX_WARM_SEATS = 2;

const warmImages = new Map<string, Promise<HTMLImageElement>>();
const warmImageObjectUrls = new Map<string, string>();
const warmData = new Map<string, Promise<unknown>>();
const warmSeats = new Map<CastId, Promise<PreparedSeat>>();
const warmSeatSlots = new Map<CastId, 0 | 1>();
const warmResidents = new Map<CastId, Promise<DrawActorFn>>();
const warmGuests = new Map<CastId, Promise<DrawActorFn>>();
const pinnedSeats = new Map<CastId, number>();
const pinnedResidents = new Map<CastId, number>();
const pinnedGuests = new Map<CastId, number>();
let warmGear: DrawGearFn | undefined;
let warmGearReady: Promise<void> | undefined;
let activeScenes = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let postFlushTrimTimer: ReturnType<typeof setTimeout> | null = null;
let onWarmCacheFlushed: (() => void) | null = null;
let onActorLayerFlush: (() => void) | null = null;
let onPrepareTrim: (() => void) | null = null;
let lastPrepareTrimAt = 0;
let prepareTrimTimer: ReturnType<typeof setTimeout> | null = null;
let prepareChain: Promise<void> = Promise.resolve();

export function setHandoverCacheFlushedHandler(cb: (() => void) | null): void {
  onWarmCacheFlushed = cb;
}

export function setHandoverActorLayerFlushHandler(cb: (() => void) | null): void {
  onActorLayerFlush = cb;
}

export function setHandoverPrepareTrimHandler(cb: (() => void) | null): void {
  onPrepareTrim = cb;
}

function schedulePostPrepareTrim(): void {
  if (!onPrepareTrim) return;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (now - lastPrepareTrimAt < 2000 || prepareTrimTimer !== null) return;
  prepareTrimTimer = setTimeout(() => {
    prepareTrimTimer = null;
    lastPrepareTrimAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    onPrepareTrim?.();
  }, 600);
}

function pinKey(map: Map<CastId, number>, key: CastId): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function unpinKey(map: Map<CastId, number>, key: CastId): void {
  const next = (map.get(key) ?? 0) - 1;
  if (next <= 0) map.delete(key);
  else map.set(key, next);
}

function disposeSeatPromise(sp: Promise<PreparedSeat>): void {
  void sp
    .then((s) => {
      if (!isPooledCanvas(s.body)) s.body.width = s.body.height = 1;
      if (!isPooledCanvas(s.rest)) s.rest.width = s.rest.height = 1;
    })
    .catch(() => {});
}

function disposeActorPromise(ap: Promise<DrawActorFn>): void {
  void ap
    .then((fn) => {
      fn.dispose?.();
    })
    .catch(() => {});
}

function releaseSharedImageKey(name: string): void {
  const p = warmImages.get(name);
  if (p) {
    warmImages.delete(name);
    void p.then((img) => { img.src = ''; }).catch(() => {});
  }
  const objUrl = warmImageObjectUrls.get(name);
  if (objUrl) {
    warmImageObjectUrls.delete(name);
    revokeObjectUrlSafe(objUrl);
  }
}

/** Source WebP assets that are baked into canvases during prepare* and never drawn at runtime. */
export function isTransientSourceImage(name: string): boolean {
  if (name === 'seats/coverage.webp') return true;
  if (name.startsWith('seats/') && name !== 'seats/tucked.webp') return true;
  if (name === 'cast-resident/coverage.webp') return true;
  if (
    name.startsWith('cast-resident/') &&
    name !== 'cast-resident/ragdoll.webp' &&
    name !== 'cast-resident/ruff.webp'
  ) {
    return true;
  }
  if (name === 'cast-guest/head-coverage.webp') return true;
  if (
    name.startsWith('cast-guest/') &&
    (name.endsWith('/coat.webp') ||
      name.endsWith('/coat-keys.webp') ||
      name.endsWith('/face.webp'))
  ) {
    return true;
  }
  return false;
}

function createScopedArtLoader() {
  const transientEntries: Array<{ promise: Promise<HTMLImageElement>; objectUrl?: string }> = [];
  const load = (name: string): Promise<HTMLImageElement> => {
    if (!isTransientSourceImage(name)) {
      return loadSharedImage(name);
    }
    const entry: { promise: Promise<HTMLImageElement>; objectUrl?: string } = {
      promise: Promise.resolve(null as unknown as HTMLImageElement),
    };
    entry.promise = loadHandoverImage(name, url(name), (objectUrl) => {
      entry.objectUrl = objectUrl;
    });
    transientEntries.push(entry);
    return entry.promise;
  };
  const release = (): void => {
    for (const entry of transientEntries) {
      void entry.promise
        .then((img) => {
          img.src = '';
        })
        .catch(() => {});
      if (entry.objectUrl) {
        revokeObjectUrlSafe(entry.objectUrl);
        entry.objectUrl = undefined;
      }
    }
    transientEntries.length = 0;
  };
  return { load, release };
}

function cancelWarmFlush(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (postFlushTrimTimer !== null) {
    clearTimeout(postFlushTrimTimer);
    postFlushTrimTimer = null;
  }
}

export function flushHandoverWarmCache(): void {
  cancelWarmFlush();
  for (const ap of warmResidents.values()) disposeActorPromise(ap);
  warmResidents.clear();
  for (const ap of warmGuests.values()) disposeActorPromise(ap);
  warmGuests.clear();
  for (const sp of warmSeats.values()) disposeSeatPromise(sp);
  warmSeats.clear();
  warmSeatSlots.clear();
  warmGear?.dispose?.();
  warmGear = undefined;
  warmGearReady = undefined;
  for (const key of Array.from(warmImages.keys())) {
    releaseSharedImageKey(key);
  }
  warmData.clear();
  releaseCanvasPool();
  onActorLayerFlush?.();
}

function scheduleWarmFlush(): void {
  cancelWarmFlush();
  if (activeScenes > 0) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    if (activeScenes === 0) {
      flushHandoverWarmCache();
      if (onWarmCacheFlushed) {
        postFlushTrimTimer = setTimeout(() => {
          postFlushTrimTimer = null;
          if (activeScenes === 0) {
            onWarmCacheFlushed?.();
          }
        }, 500);
      }
    }
  }, WARM_IDLE_TTL_MS);
}

function evictUnpinnedExcept<V>(
  map: Map<CastId, V>,
  pinned: Map<CastId, number>,
  keep: ReadonlySet<CastId>,
  max: number,
  onEvict?: (val: V, key: CastId) => void,
): void {
  for (const key of Array.from(map.keys())) {
    if (map.size <= max) break;
    if (keep.has(key) || (pinned.get(key) ?? 0) > 0) continue;
    const val = map.get(key);
    map.delete(key);
    if (val !== undefined) onEvict?.(val, key);
  }
}

function touchLru<K, V>(map: Map<K, V>, key: K, val: V): void {
  map.delete(key);
  map.set(key, val);
}

function loadSharedImage(name: string): Promise<HTMLImageElement> {
  let ready = warmImages.get(name);
  if (!ready) {
    const assetUrl = url(name);
    const task = loadHandoverImage(name, assetUrl, (objectUrl) => {
      if (warmImages.get(name) === task) {
        const prev = warmImageObjectUrls.get(name);
        if (prev && prev !== objectUrl) revokeObjectUrlSafe(prev);
        warmImageObjectUrls.set(name, objectUrl);
      } else {
        revokeObjectUrlSafe(objectUrl);
      }
    }).catch((err) => {
      if (warmImages.get(name) === task) {
        warmImages.delete(name);
        const retained = warmImageObjectUrls.get(name);
        if (retained) {
          warmImageObjectUrls.delete(name);
          revokeObjectUrlSafe(retained);
        }
      }
      throw err;
    });
    ready = task;
    warmImages.set(name, ready);
  }
  return ready;
}

function pruneUnusedSharedImages(from: CastId, to: CastId, keepGear: boolean): void {
  const keep = new Set<string>(['seats/tucked.webp']);
  if (from === 'siamese') {
    keep.add('resident-part/motion.webp');
  } else {
    if (from === 'ragdoll') keep.add('cast-resident/ragdoll.webp');
    if (from !== 'black') keep.add('cast-resident/ruff.webp');
  }
  if (to === 'black') {
    keep.add('guest-part/lighting.webp');
    keep.add('guest-part/face.webp');
    keep.add('guest-part/neck.webp');
    keep.add('guest-part/lids.webp');
  } else {
    keep.add('cast-guest/neck.webp');
    keep.add(`cast-guest/${to}/eyes.webp`);
  }
  if (keepGear || warmGear) {
    keep.add('accessories/gear.webp');
  }
  for (const key of Array.from(warmImages.keys())) {
    if (!keep.has(key)) {
      releaseSharedImageKey(key);
    }
  }
}

function loadSharedData(name: string): Promise<any> {
  let ready = warmData.get(name);
  if (!ready) {
    ready = fetch(url(name))
      .then((response) => {
        if (!response.ok) throw new Error('Unavailable handover data ' + name);
        return response.json();
      })
      .catch((err) => {
        if (warmData.get(name) === ready) warmData.delete(name);
        throw err;
      });
    warmData.set(name, ready);
  }
  return ready;
}

function allocateSeatSlot(): 0 | 1 {
  let slot0Used = false;
  for (const s of warmSeatSlots.values()) {
    if (s === 0) slot0Used = true;
  }
  return slot0Used ? 1 : 0;
}

function getSharedSeat(id: CastId, keepIds: ReadonlySet<CastId>): Promise<PreparedSeat> {
  let ready = warmSeats.get(id);
  if (ready) {
    touchLru(warmSeats, id, ready);
    return ready;
  }
  // Free an unpinned seat slot BEFORE writing into its pooled canvas pair so no live seat is overwritten.
  evictUnpinnedExcept(warmSeats, pinnedSeats, keepIds, MAX_WARM_SEATS - 1, (sp, evictedId) => {
    warmSeatSlots.delete(evictedId);
    disposeSeatPromise(sp);
  });
  const slot = allocateSeatSlot();
  warmSeatSlots.set(id, slot);
  ready = (async () => {
    const art = createScopedArtLoader();
    try {
      return await prepareSeat(id, art.load, loadSharedData('seats/layout.json'), slot);
    } finally {
      art.release();
    }
  })().catch((err) => {
    if (warmSeats.get(id) === ready) {
      warmSeats.delete(id);
      warmSeatSlots.delete(id);
    }
    throw err;
  });
  warmSeats.set(id, ready);
  return ready;
}

function getSharedResident(
  id: CastId,
  seat: PreparedSeat,
  isCancelled?: () => boolean,
): Promise<DrawActorFn> {
  let ready = warmResidents.get(id);
  if (ready) {
    touchLru(warmResidents, id, ready);
    return ready;
  }
  // Evict previous resident BEFORE writing into the shared resident pooled canvases.
  evictUnpinnedExcept(warmResidents, pinnedResidents, new Set([id]), 0, (ap) => {
    disposeActorPromise(ap);
  });
  ready = (async () => {
    if (isCancelled?.()) throw new HandoverCancelledError();
    if (id === 'siamese') {
      const actors = installActors(
        (path) => (path === 'base/siamese.webp' ? Promise.resolve(seat.rest) : loadSharedImage(path)),
        loadSharedData,
      );
      await actors.prepareResident();
      if (isCancelled?.()) {
        actors.dispose?.();
        throw new HandoverCancelledError();
      }
      const draw = actors.drawResident as DrawActorFn;
      draw.dispose = () => actors.dispose?.();
      return draw;
    }
    const art = createScopedArtLoader();
    try {
      const { prepareCastResident } = await import('./castResident.js');
      if (isCancelled?.()) throw new HandoverCancelledError();
      const draw = await prepareCastResident(id, art.load, loadSharedData, seat.rest, isCancelled);
      if (!draw || isCancelled?.()) throw new HandoverCancelledError();
      return draw as DrawActorFn;
    } finally {
      art.release();
    }
  })().catch((err) => {
    if (warmResidents.get(id) === ready) warmResidents.delete(id);
    throw err;
  });
  warmResidents.set(id, ready);
  return ready;
}

function getSharedGuest(
  id: CastId,
  seat: PreparedSeat,
  isCancelled?: () => boolean,
): Promise<DrawActorFn> {
  let ready = warmGuests.get(id);
  if (ready) {
    touchLru(warmGuests, id, ready);
    return ready;
  }
  // Evict previous guest BEFORE writing into the shared guest/throat pooled canvases.
  evictUnpinnedExcept(warmGuests, pinnedGuests, new Set([id]), 0, (ap) => {
    disposeActorPromise(ap);
  });
  ready = (async () => {
    if (isCancelled?.()) throw new HandoverCancelledError();
    if (id === 'black') {
      const actors = installActors(
        (path) => (path === 'base/black.webp' ? Promise.resolve(seat.rest) : loadSharedImage(path)),
        loadSharedData,
      );
      await actors.prepareGuest();
      if (isCancelled?.()) {
        actors.dispose?.();
        throw new HandoverCancelledError();
      }
      const draw = actors.drawGuest as DrawActorFn;
      draw.dispose = () => actors.dispose?.();
      return draw;
    }
    const art = createScopedArtLoader();
    let ownershipTransferred = false;
    try {
      const { prepareCastGuest } = await import('./castGuest.js');
      if (isCancelled?.()) throw new HandoverCancelledError();
      ownershipTransferred = true;
      const draw = await prepareCastGuest(
        id,
        art.load,
        loadSharedData,
        seat.body,
        seat.rest,
        isCancelled,
        art.release,
      );
      if (!draw || isCancelled?.()) {
        draw?.dispose?.();
        art.release();
        throw new HandoverCancelledError();
      }
      return draw as DrawActorFn;
    } catch (err) {
      if (!ownershipTransferred) art.release();
      throw err;
    }
  })().catch((err) => {
    if (warmGuests.get(id) === ready) warmGuests.delete(id);
    throw err;
  });
  warmGuests.set(id, ready);
  return ready;
}

function loadSharedGear(): Promise<void> {
  return (warmGearReady ??= prepareAccessories(loadSharedImage)
    .then((paint) => {
      warmGear = paint;
    })
    .catch((err) => {
      warmGearReady = undefined;
      throw err;
    }));
}

/** Prepares a handover scene backed by a serialized fixed-slot canvas pool that auto-flushes when idle. */
export async function prepareActorScene(
  from: CastId,
  to: CastId,
  accessories?: () => CastAccessorySettings,
  isCancelled?: () => boolean,
): Promise<ActorScene> {
  cancelWarmFlush();

  // Serialize preparation so rapid consecutive clicks never run multiple heavy
  // coat-expansion pipelines in parallel or overwrite each other's pooled canvases.
  const prevTurn = prepareChain;
  let releaseTurn!: () => void;
  prepareChain = new Promise<void>((resolve) => {
    releaseTurn = resolve;
  });

  await prevTurn;
  if (isCancelled?.()) {
    releaseTurn();
    scheduleWarmFlush();
    throw new HandoverCancelledError();
  }

  activeScenes++;
  pinKey(pinnedResidents, from);
  pinKey(pinnedGuests, to);
  pinKey(pinnedSeats, from);
  pinKey(pinnedSeats, to);
  let released = false;

  let drawResidentPose: DrawActorFn | undefined;
  let drawGuest: DrawActorFn | undefined;
  let opening: PreparedSeat;

  const releasePins = () => {
    unpinKey(pinnedResidents, from);
    unpinKey(pinnedGuests, to);
    unpinKey(pinnedSeats, from);
    unpinKey(pinnedSeats, to);
    // Do not retain half-baked progressive actors in warm cache if a switch was cancelled early;
    // disposing them immediately releases their transient WebP sources and guarantees seat safety.
    if (drawResidentPose?.isComplete?.() === false && (pinnedResidents.get(from) ?? 0) === 0) {
      const cached = warmResidents.get(from);
      if (cached) {
        warmResidents.delete(from);
        disposeActorPromise(cached);
      }
    }
    if (drawGuest?.isComplete?.() === false && (pinnedGuests.get(to) ?? 0) === 0) {
      const cached = warmGuests.get(to);
      if (cached) {
        warmGuests.delete(to);
        disposeActorPromise(cached);
      }
    }
    evictUnpinnedExcept(warmResidents, pinnedResidents, new Set(), MAX_WARM_RESIDENTS, (ap) => {
      disposeActorPromise(ap);
    });
    evictUnpinnedExcept(warmGuests, pinnedGuests, new Set(), MAX_WARM_GUESTS, (ap) => {
      disposeActorPromise(ap);
    });
    evictUnpinnedExcept(warmSeats, pinnedSeats, new Set(), MAX_WARM_SEATS, (sp, evictedId) => {
      warmSeatSlots.delete(evictedId);
      disposeSeatPromise(sp);
    });
  };

  function activeGear() {
    const gear = accessories?.();
    return gear && (gear.headphones || gear.collar !== 'none') ? gear : undefined;
  }
  try {
    const keepSeats = new Set<CastId>([from, to]);
    // Prepare seats first into their dedicated 0/1 pool slots so resident & guest can read them safely.
    const fromSeat = await getSharedSeat(from, keepSeats);
    if (isCancelled?.()) throw new HandoverCancelledError();
    const toSeat = from === to ? fromSeat : await getSharedSeat(to, keepSeats);
    if (isCancelled?.()) throw new HandoverCancelledError();
    opening = fromSeat;

    const gearNow = activeGear();
    [drawResidentPose, drawGuest] = await Promise.all([
      getSharedResident(from, fromSeat, isCancelled),
      getSharedGuest(to, toSeat, isCancelled),
      gearNow ? loadSharedGear() : undefined,
    ]);
    if (isCancelled?.()) throw new HandoverCancelledError();
    pruneUnusedSharedImages(from, to, Boolean(gearNow));
    schedulePostPrepareTrim();
  } catch (err) {
    activeScenes = Math.max(0, activeScenes - 1);
    releasePins();
    scheduleWarmFlush();
    throw err;
  } finally {
    releaseTurn();
  }

  const residentDraw = drawResidentPose!;
  const guestDraw = drawGuest!;

  function drawResident(ctx: CanvasRenderingContext2D, seconds: number, behind?: (head: AccessoryHead) => void) {
    const pose = residentDraw(ctx, seconds, behind);
    const lift = (seconds - castContact) / .06;
    if (lift > 0 && lift < 1) opening.drawLiftingPaw(ctx, lift);
    return pose;
  }

  function paintActor(
    ctx: CanvasRenderingContext2D,
    time: number,
    draw: DrawActorFn,
    gear?: CastAccessorySettings,
  ) {
    ctx.save();
    const paintGear = warmGear;
    if (paintGear && gear) {
      const behind = gear.headphones ? (head: AccessoryHead) => paintGear(ctx, head, gear, true) : undefined;
      const head = draw(ctx, time, behind)?.head;
      if (head) paintGear(ctx, head, gear);
    } else {
      draw(ctx, time);
    }
    ctx.restore();
  }

  return {
    drawResident,
    drawGuest: guestDraw,
    paintCats(ctx, seconds) {
      const gear = activeGear();
      // Auto headphones may turn on after the bare actors have started moving.
      if (gear && !warmGearReady) void loadSharedGear().catch(() => {});
      paintActor(ctx, seconds, drawResident, gear);
      paintActor(ctx, seconds, guestDraw, gear);
    },
    pumpWarmup(budgetMs: number) {
      if (released) return;
      const start = performance.now();
      if (residentDraw.pump && residentDraw.isComplete?.() === false) {
        residentDraw.pump(Math.min(budgetMs, 3));
      }
      const remaining = budgetMs - (performance.now() - start);
      if (remaining > 0.4 && guestDraw.pump && guestDraw.isComplete?.() === false) {
        guestDraw.pump(remaining);
      }
    },
    dispose() {
      if (released) return;
      released = true;
      activeScenes = Math.max(0, activeScenes - 1);
      releasePins();
      scheduleWarmFlush();
    },
  };
}
