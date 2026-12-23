export type UploadQualityKey = 'fast' | 'balanced' | 'high';

export interface UploadQualityPreset {
  key: UploadQualityKey;
  label: string;
  hint: string;
  maxWidth: number;
  maxHeight: number;
  webpQuality: number;
  pdfTargetWidth: number;
}

export const UPLOAD_QUALITY_PRESETS: Record<UploadQualityKey, UploadQualityPreset> = {
  fast: {
    key: 'fast',
    label: 'Fast',
    hint: 'Smallest files · best for slow 3G/4G',
    maxWidth: 960,
    maxHeight: 960,
    webpQuality: 0.62,
    pdfTargetWidth: 960
  },
  balanced: {
    key: 'balanced',
    label: 'Balanced',
    hint: 'Sharp Chinese text · compact size',
    maxWidth: 1280,
    maxHeight: 1280,
    webpQuality: 0.76,
    pdfTargetWidth: 1280
  },
  high: {
    key: 'high',
    label: 'High',
    hint: 'Sharpest detail · larger upload',
    maxWidth: 1600,
    maxHeight: 1600,
    webpQuality: 0.86,
    pdfTargetWidth: 1600
  }
};

export function getQualityPreset(key?: string | null): UploadQualityPreset {
  const k = String(key || '').toLowerCase();
  if (k === 'fast') return UPLOAD_QUALITY_PRESETS.fast;
  if (k === 'high') return UPLOAD_QUALITY_PRESETS.high;
  return UPLOAD_QUALITY_PRESETS.balanced;
}

export function formatBytesCompact(bytes: number): string {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function makeAbortError(message = 'Upload cancelled.'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object' && 'name' in err && (err as any).name === 'AbortError') return true;
  const msg = String((err as any)?.message || err).toLowerCase();
  return msg.includes('upload cancelled') || msg.includes('aborted');
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw makeAbortError();
  }
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(makeAbortError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function isTransientUploadError(err: unknown): boolean {
  if (isAbortError(err)) return false;
  const msg = String((err as any)?.message || err).toLowerCase();
  if (
    msg.includes('teacher or administrator access required') ||
    msg.includes('please sign in again') ||
    msg.includes('unsupported file') ||
    msg.includes('file too large') ||
    msg.includes('invalid')
  ) {
    return false;
  }
  const status = Number((err as any)?.status || 0);
  if (status === 408 || status === 429 || (status >= 500 && status < 600)) return true;
  return (
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('connection') ||
    msg.includes('gateway') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('429')
  );
}

/**
 * Fast synchronous dual-seed FNV-1a fingerprint over raw bytes + length.
 * Used to deduplicate identical embedded images across slides even when
 * PowerPoint stores them under different internal filenames.
 */
export function fingerprintBytes(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ len;
  // For very large files (> 2 MB), stride-sample while always including head & tail
  const step = len > 2 * 1024 * 1024 ? Math.floor(len / 524288) : 1;
  for (let i = 0; i < len; i += step) {
    const b = bytes[i];
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= b ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  const tailStart = Math.max(0, len - 64);
  for (let i = tailStart; i < len; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193) >>> 0;
  }
  return `${len.toString(36)}_${h1.toString(16).padStart(8, '0')}_${h2.toString(16).padStart(8, '0')}`;
}

export interface CompressedImageResult {
  blob: Blob;
  ext: string;
  originalBytes: number;
  optimizedBytes: number;
  wasCompressed: boolean;
}

const SKIP_COMPRESS_EXTS = new Set(['.svg', '.gif', '.mp3', '.wav', '.ogg', '.m4a', '.aac']);
const MIN_BYTES_TO_COMPRESS = 18 * 1024; // Tiny icons (<18 KB) rarely benefit from re-encoding

function loadImageElement(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Image decode failed.'));
    };
    img.src = url;
  });
}

function canvasToWebpOrJpeg(canvas: HTMLCanvasElement, quality: number, preserveAlpha: boolean): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob(
      (webpBlob) => {
        if (webpBlob && webpBlob.type === 'image/webp') {
          return resolve(webpBlob);
        }
        if (preserveAlpha) {
          return resolve(webpBlob || null);
        }
        canvas.toBlob((jpegBlob) => resolve(jpegBlob || webpBlob || null), 'image/jpeg', quality);
      },
      'image/webp',
      quality
    );
  });
}

/**
 * Browser-side raster image resize & WebP compression.
 * Preserves SVG, animated GIF, and audio untouched; keeps original bytes
 * if decoding fails or if the re-encoded image is not meaningfully smaller.
 */
export async function compressImageBlobIfHelpful(
  blob: Blob,
  ext: string,
  preset: UploadQualityPreset
): Promise<CompressedImageResult> {
  const lowerExt = String(ext || '').toLowerCase();
  const originalBytes = blob.size || 0;

  if (
    typeof document === 'undefined' ||
    SKIP_COMPRESS_EXTS.has(lowerExt) ||
    originalBytes <= MIN_BYTES_TO_COMPRESS
  ) {
    return {
      blob,
      ext: lowerExt || '.png',
      originalBytes,
      optimizedBytes: originalBytes,
      wasCompressed: false
    };
  }

  let canvas: HTMLCanvasElement | null = null;
  try {
    const img = await loadImageElement(blob);
    const srcW = img.naturalWidth || img.width || 0;
    const srcH = img.naturalHeight || img.height || 0;
    if (srcW <= 0 || srcH <= 0) {
      return { blob, ext: lowerExt, originalBytes, optimizedBytes: originalBytes, wasCompressed: false };
    }

    const scale = Math.min(1, preset.maxWidth / srcW, preset.maxHeight / srcH);
    const dstW = Math.max(1, Math.round(srcW * scale));
    const dstH = Math.max(1, Math.round(srcH * scale));

    // Skip already-tiny & already-WebP images that don't need resizing
    if (scale >= 1 && lowerExt === '.webp' && originalBytes < 120 * 1024 && preset.key !== 'fast') {
      return { blob, ext: lowerExt, originalBytes, optimizedBytes: originalBytes, wasCompressed: false };
    }

    canvas = document.createElement('canvas');
    canvas.width = dstW;
    canvas.height = dstH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { blob, ext: lowerExt, originalBytes, optimizedBytes: originalBytes, wasCompressed: false };
    }

    const preserveAlpha = lowerExt === '.png' || lowerExt === '.webp';
    if (!preserveAlpha) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, dstW, dstH);
    }
    ctx.drawImage(img, 0, 0, dstW, dstH);

    const encoded = await canvasToWebpOrJpeg(canvas, preset.webpQuality, preserveAlpha);
    if (!encoded || encoded.size <= 0) {
      return { blob, ext: lowerExt, originalBytes, optimizedBytes: originalBytes, wasCompressed: false };
    }

    // Only accept compressed output when it actually saves bytes (or converts BMP to WebP)
    const isBmp = lowerExt === '.bmp';
    if (!isBmp && encoded.size >= originalBytes * 0.96) {
      return { blob, ext: lowerExt, originalBytes, optimizedBytes: originalBytes, wasCompressed: false };
    }

    const newExt = encoded.type === 'image/jpeg' ? '.jpg' : encoded.type === 'image/webp' ? '.webp' : lowerExt;
    return {
      blob: encoded,
      ext: newExt,
      originalBytes,
      optimizedBytes: encoded.size,
      wasCompressed: true
    };
  } catch {
    return { blob, ext: lowerExt, originalBytes, optimizedBytes: originalBytes, wasCompressed: false };
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  signal?: AbortSignal;
  onRetry?: (attempt: number, maxRetries: number, err: unknown) => void;
}

export async function runUploadWithRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const maxRetries = typeof opts.maxRetries === 'number' ? Math.max(0, opts.maxRetries) : 2;
  const baseDelayMs = typeof opts.baseDelayMs === 'number' ? opts.baseDelayMs : 800;
  let lastErr: unknown = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    throwIfAborted(opts.signal);
    try {
      return await fn();
    } catch (err) {
      if (isAbortError(err) || opts.signal?.aborted) {
        throw makeAbortError();
      }
      lastErr = err;
      if (attempt >= maxRetries || !isTransientUploadError(err)) {
        throw err;
      }
      if (typeof opts.onRetry === 'function') {
        opts.onRetry(attempt + 1, maxRetries, err);
      }
      const delayMs = baseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
      await abortableSleep(delayMs, opts.signal);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Upload failed.');
}

export async function runWithConcurrencyPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal
): Promise<R[]> {
  const total = items.length;
  const results = new Array<R>(total);
  if (total === 0) return results;

  const limit = Math.max(1, Math.min(total, Math.floor(concurrency) || 1));
  let nextIndex = 0;
  let fatalAbort: Error | null = null;

  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      if (fatalAbort || signal?.aborted) {
        if (!fatalAbort) fatalAbort = makeAbortError();
        return;
      }
      const current = nextIndex++;
      if (current >= total) return;
      try {
        results[current] = await worker(items[current], current);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) {
          fatalAbort = makeAbortError();
          return;
        }
        throw err;
      }
    }
  });

  await Promise.all(runners);
  if (fatalAbort || signal?.aborted) {
    throw fatalAbort || makeAbortError();
  }
  return results;
}
