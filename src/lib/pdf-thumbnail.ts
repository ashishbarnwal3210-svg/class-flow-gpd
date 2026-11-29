import * as pdfjsLib from 'pdfjs-dist';

if (typeof window !== 'undefined' && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
}

const memoryCache = new Map<string, string>();

function getStorageKey(url: string): string {
  // Extract path without query parameters to reuse across token renewals
  try {
    const parsed = new URL(url);
    return `cf_thumb_${parsed.pathname}`;
  } catch {
    return `cf_thumb_${url.split('?')[0]}`;
  }
}

export async function getPdfFirstPageThumbnail(signedUrl: string): Promise<string | null> {
  const cacheKey = getStorageKey(signedUrl);

  // 1. Check memory cache (instant 0ms)
  if (memoryCache.has(cacheKey)) {
    return memoryCache.get(cacheKey)!;
  }

  // 2. Check sessionStorage (instant 0ms)
  if (typeof window !== 'undefined') {
    try {
      const stored = sessionStorage.getItem(cacheKey);
      if (stored) {
        memoryCache.set(cacheKey, stored);
        return stored;
      }
    } catch {}
  }

  // 3. Fast lightweight render on tiny canvas (~130px width, scale 0.22)
  try {
    const loadingTask = pdfjsLib.getDocument({
      url: signedUrl,
      disableRange: false,
      disableStream: false,
    });

    const doc = await loadingTask.promise;
    const page = await doc.getPage(1);
    
    // Scale 0.22 is ultra-fast to render (< 20ms) and perfectly crisp for 105px card covers
    const viewport = page.getViewport({ scale: 0.22 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      try { doc.cleanup(); doc.destroy(); } catch {}
      return null;
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    const dataUrl = canvas.toDataURL('image/jpeg', 0.75);

    try {
      doc.cleanup();
      doc.destroy();
    } catch {}

    memoryCache.set(cacheKey, dataUrl);
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.setItem(cacheKey, dataUrl);
      } catch {}
    }
    return dataUrl;
  } catch {
    return null;
  }
}
