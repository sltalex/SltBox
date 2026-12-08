import { prepareHead } from './castHead.js';
import { installActors } from './actors.js';
import { createGuestCoatAtlas } from './guestCoatTurn.js';
import { isPooledCanvas } from './canvasPool.js';

const colorfulCats = new Set(['siamese', 'ragdoll', 'orange-tabby', 'calico', 'tuxedo']);
const motionCoatCats = new Set(['orange-tabby', 'calico', 'tuxedo']);

function shrinkOwnedCanvas(el) {
  if (el && typeof el.getContext === 'function' && !isPooledCanvas(el)) {
    el.width = 1;
    el.height = 1;
  }
}

/** Each performer owns its cached poses. Its paths, registration, choreography
 * and jaw transition are shared with the approved black guest. */
export async function prepareCastGuest(
  id,
  loadArt,
  loadData,
  nativeBody,
  restBody = nativeBody,
  isCancelled,
  onSourcesDone,
) {
  let sourcesReleased = false;
  const releaseSourcesOnce = () => {
    if (!sourcesReleased) {
      sourcesReleased = true;
      onSourcesDone?.();
    }
  };

  if (isCancelled?.()) {
    releaseSourcesOnce();
    return null;
  }
  if (id === 'black') {
    const actor = installActors(
      path => path === 'base/black.webp' ? Promise.resolve(restBody) : loadArt(path), loadData,
    );
    try {
      await actor.prepareGuest();
    } finally {
      releaseSourcesOnce();
    }
    if (isCancelled?.()) {
      actor.dispose?.();
      return null;
    }
    const draw = actor.drawGuest;
    draw.isComplete = () => true;
    draw.dispose = () => actor.dispose?.();
    return draw;
  }
  if (!colorfulCats.has(id)) {
    releaseSourcesOnce();
    throw new RangeError('Unknown guest cat ' + id);
  }
  const base = 'cast-guest/' + id + '/';
  let atlas = null;
  let head = null;
  let actor = null;
  try {
    const [motion, face, paintImage, layout, preparedHead, mesh, prefetchedKeys] = await Promise.all([
      loadData('guest-part/motion.json'),
      loadData(base + 'face.json'),
      loadArt(base + 'coat.webp'),
      loadData(base + 'coat.json'),
      prepareHead(id, loadArt, loadData),
      loadData('cast-guest/seat-warp.json'),
      motionCoatCats.has(id) ? loadArt(base + 'coat-keys.webp') : Promise.resolve(null),
    ]);
    head = preparedHead;
    if (isCancelled?.()) {
      shrinkOwnedCanvas(head?.atlas);
      releaseSourcesOnce();
      return null;
    }
    const keyImage = layout.motion
      ? (prefetchedKeys || await loadArt(base + 'coat-keys.webp'))
      : null;
    if (isCancelled?.()) {
      shrinkOwnedCanvas(head?.atlas);
      releaseSourcesOnce();
      return null;
    }
    // Pose paths are still all distinct. Where another pose has matching paint,
    // point only its texture index at the same atlas cell.
    const paint = Array.from(atob(layout.poses), char => char.charCodeAt(0));
    const rects = layout.rects.slice();
    atlas = createGuestCoatAtlas({
      paintImage,
      keyImage,
      layout,
      rects,
      indices: paint,
      motion,
      mesh,
      nativeBody,
      onComplete: releaseSourcesOnce,
    });
    if (isCancelled?.()) {
      atlas.dispose();
      shrinkOwnedCanvas(head?.atlas);
      releaseSourcesOnce();
      return null;
    }
    const geometry = Object.fromEntries(Object.entries(motion.geometry).map(([name, rows]) =>
      [name, rows.map(([index, ...pose]) => [paint[index], ...pose])],
    ));
    const parts = {
      'guest-part/neck.webp': 'cast-guest/neck.webp',
      'guest-part/lids.webp': base + 'eyes.webp',
    };
    actor = installActors(
      path => path === 'base/black.webp' ? Promise.resolve(restBody) :
        path === 'guest-part/face.webp' ? Promise.resolve(head.atlas) :
        path === 'guest-part/lighting.webp' ? Promise.resolve(atlas.canvas) : loadArt(parts[path] || path),
      path => path === 'guest-part/motion.json'
        ? Promise.resolve({
            ...motion,
            ...face,
            geometry,
            views: head.views,
            texture: layout.tile,
            coatRects: rects,
            ensureCoat: atlas.ensureRect,
          })
        : loadData(path),
    );
    await actor.prepareGuest();
    if (isCancelled?.()) {
      actor.dispose?.();
      atlas.dispose();
      shrinkOwnedCanvas(head?.atlas);
      releaseSourcesOnce();
      return null;
    }
    const draw = actor.drawGuest;
    const ownedAtlas = atlas;
    const ownedHeadAtlas = head.atlas;
    const ownedActor = actor;
    draw.pump = (budgetMs) => ownedAtlas.pump(budgetMs);
    draw.isComplete = () => ownedAtlas.isComplete();
    draw.dispose = () => {
      ownedActor.dispose?.();
      ownedAtlas.dispose();
      shrinkOwnedCanvas(ownedAtlas.canvas);
      shrinkOwnedCanvas(ownedHeadAtlas);
      releaseSourcesOnce();
    };
    return draw;
  } catch (err) {
    actor?.dispose?.();
    atlas?.dispose();
    shrinkOwnedCanvas(head?.atlas);
    releaseSourcesOnce();
    throw err;
  }
}

