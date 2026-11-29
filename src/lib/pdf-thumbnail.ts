import * as pdfjsLib from 'pdfjs-dist';

if (typeof window !== 'undefined' && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
}

const thumbnailCache = new Map<string, string>();

export async function getPdfFirstPageThumbnail(signedUrl: string): Promise<string | null> {
  if (thumbnailCache.has(signedUrl)) {
    return thumbnailCache.get(signedUrl)!;
  }

  try {
    const loadingTask = pdfjsLib.getDocument({
      url: signedUrl,
      cMapUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/cmaps/',
      cMapPacked: true,
    });
    const doc = await loadingTask.promise;
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: 0.45 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
    try {
      doc.cleanup();
      doc.destroy();
    } catch {}
    thumbnailCache.set(signedUrl, dataUrl);
    return dataUrl;
  } catch {
    return null;
  }
}
