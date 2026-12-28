import { invoke } from '@tauri-apps/api/core';
import { defaultSettings } from './defaults';
import { KuroCat } from './pet/kuroCat';
import type { PetProfile } from './socialBridge';

interface PortraitRequest { id: string; cats: PetProfile[] }

export function createWandPodiumPortraitPoll() {
  let lastId = '';
  let rendering = false;
  return async () => {
    if (rendering || document.hidden) return;
    rendering = true;
    try {
      const request = await invoke<PortraitRequest | null>('get_wand_portrait_request', { previous: lastId });
      if (!request) return;
      lastId = request.id;
      const images: Record<string, string> = {};
      for (const cat of request.cats.slice(0, 3)) {
        try {
          images[cat.user_id] = await renderPortrait(cat);
        } catch (error) {
          console.warn('[SevenPaws] Could not draw a podium portrait', error);
        }
      }
      await invoke('save_wand_portraits', { reply: { id: request.id, images } });
    } finally {
      rendering = false;
    }
  };
}

async function renderPortrait({ outfit }: PetProfile) {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:420px;height:320px;pointer-events:none';
  document.body.append(host);
  let cat: KuroCat | undefined;
  try {
    cat = new KuroCat(host, { ...defaultSettings, ...outfit.desktop, coat: outfit.coat, idleActions: false }, outfit.cats);
    // Give the embedded renderer time to load the selected outfit and draw its first frame.
    await new Promise(resolve => window.setTimeout(resolve, outfit.cats.length ? 500 : 100));
    const pose = cat.capturePoseDataUrl();
    if (!pose) return '';
    const image = new Image();
    image.src = pose;
    await image.decode();
    const ratio = Math.min(1, 192 / Math.max(image.width, image.height));
    const thumbnail = document.createElement('canvas');
    thumbnail.width = Math.max(1, Math.round(image.width * ratio));
    thumbnail.height = Math.max(1, Math.round(image.height * ratio));
    thumbnail.getContext('2d')!.drawImage(image, 0, 0, thumbnail.width, thumbnail.height);
    return thumbnail.toDataURL('image/png');
  } finally {
    cat?.destroy();
    host.remove();
  }
}
