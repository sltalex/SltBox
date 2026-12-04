function inferImageMime(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return '';
}

export function revokeObjectUrlSafe(objectUrl: string | null | undefined): void {
  if (!objectUrl) return;
  if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
  try {
    URL.revokeObjectURL(objectUrl);
  } catch {
    // Ignore revoke failures in restricted or non-DOM environments
  }
}

function loadImageElement(
  src: string,
  crossOrigin?: string,
): Promise<{ image: HTMLImageElement; decoded: boolean }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    if (crossOrigin) {
      image.crossOrigin = crossOrigin;
    }
    let settled = false;
    const cleanup = () => {
      image.onload = null;
      image.onerror = null;
    };
    const finishLoaded = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (image.naturalWidth === 0 || image.naturalHeight === 0) {
        reject(new Error('Decoded handover image has zero dimensions: ' + src));
        return;
      }
      // Best-effort decode after `load` has already succeeded; never abort playback
      // if macOS 12 WKWebView rejects `decode()` on detached WebP elements.
      if (typeof image.decode === 'function') {
        image.decode().then(
          () => resolve({ image, decoded: true }),
          () => resolve({ image, decoded: false }),
        );
      } else {
        resolve({ image, decoded: false });
      }
    };
    image.onload = finishLoaded;
    image.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Failed to load handover image: ' + src));
    };
    image.src = src;
    if (image.complete && image.naturalWidth > 0 && !settled) {
      finishLoaded();
    }
  });
}

async function loadDirectFallback(assetUrl: string): Promise<HTMLImageElement> {
  try {
    const { image } = await loadImageElement(assetUrl, 'anonymous');
    return image;
  } catch {
    const { image } = await loadImageElement(assetUrl);
    return image;
  }
}

function prefersDirectHttpImageLoad(): boolean {
  if (typeof window === 'undefined' || !window.location) return false;
  const proto = window.location.protocol;
  if (proto !== 'http:' && proto !== 'https:') return false;
  // Keep Blob URL path on Safari / WebKit (macOS WKWebView) where custom scheme
  // and WebKit WebP decoding have edge cases (#182); Chromium / WebView2 loads
  // same-origin HTTP assets directly without duplicating Blob storage per click.
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isChromium = /Chrome|Chromium|Edg\//i.test(ua);
  return isChromium;
}

/**
 * Loads a handover sprite image in a way that stays origin-clean and reliable on
 * macOS 12 WKWebView (`tauri://localhost` custom `WKURLSchemeHandler`) as well as
 * WebView2, WebKitGTK, standard browsers, and `file://` previews.
 */
export async function loadHandoverImage(
  name: string,
  assetUrl: string,
  onRetainObjectUrl?: (objectUrl: string) => void,
): Promise<HTMLImageElement> {
  if (prefersDirectHttpImageLoad()) {
    try {
      const { image } = await loadImageElement(assetUrl, 'anonymous');
      return image;
    } catch {
      // Fall through to Blob URL loader if direct HTTP load fails.
    }
  }

  if (
    typeof fetch === 'function' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    let objectUrl: string | null = null;
    try {
      const response = await fetch(assetUrl);
      if (!response.ok) {
        throw new Error('HTTP ' + response.status + ' fetching handover image ' + name);
      }
      const inferredMime = inferImageMime(name);
      let blob: Blob =
        typeof response.blob === 'function'
          ? await response.blob()
          : new Blob([await response.arrayBuffer()], { type: inferredMime });
      if (
        inferredMime &&
        (!blob.type || blob.type === 'application/octet-stream') &&
        typeof blob.slice === 'function'
      ) {
        blob = blob.slice(0, blob.size, inferredMime);
      }
      objectUrl = URL.createObjectURL(blob);
      const { image, decoded } = await loadImageElement(objectUrl);
      const createdUrl = objectUrl;
      objectUrl = null;
      if (decoded || !onRetainObjectUrl) {
        revokeObjectUrlSafe(createdUrl);
      } else {
        onRetainObjectUrl(createdUrl);
      }
      return image;
    } catch (fetchErr) {
      revokeObjectUrlSafe(objectUrl);
      objectUrl = null;
      try {
        return await loadDirectFallback(assetUrl);
      } catch (directErr) {
        throw directErr instanceof Error ? directErr : fetchErr;
      }
    }
  }

  return loadDirectFallback(assetUrl);
}
