import { requireBackend } from './supabase';

const signedUrlCache = new Map<string, { url: string; expiresAt: number }>();

export async function getCachedSignedUrl(storagePath: string, downloadName?: string): Promise<string | null> {
  const cacheKey = `${storagePath}:${downloadName || ''}`;
  const cached = signedUrlCache.get(cacheKey);
  const now = Date.now();
  if (cached && cached.expiresAt > now + 60000) {
    return cached.url;
  }

  try {
    const { data, error } = await requireBackend().storage
      .from('classflow-resources')
      .createSignedUrl(storagePath, 3600, downloadName ? { download: downloadName } : {});

    if (error || !data?.signedUrl) return null;
    signedUrlCache.set(cacheKey, { url: data.signedUrl, expiresAt: now + 3500000 });
    return data.signedUrl;
  } catch {
    return null;
  }
}
