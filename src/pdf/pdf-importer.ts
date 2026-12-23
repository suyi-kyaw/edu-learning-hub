import * as pdfjsLib from 'pdfjs-dist';
import { UploadQualityKey, getQualityPreset, throwIfAborted } from '../teacher/media-optimizer';

const PDF_IMPORTER_SRC =
  typeof document !== 'undefined' && document.currentScript && 'src' in document.currentScript
    ? String((document.currentScript as HTMLScriptElement).src || '')
    : '';

let resolvedWorkerSrc = '/vendor/pdf.worker.min.mjs';
if (PDF_IMPORTER_SRC) {
  try {
    resolvedWorkerSrc = new URL('pdf.worker.min.mjs', PDF_IMPORTER_SRC).href;
  } catch {
    resolvedWorkerSrc = '/vendor/pdf.worker.min.mjs';
  }
}
pdfjsLib.GlobalWorkerOptions.workerSrc = resolvedWorkerSrc;

export interface RenderedPdfSlidePage {
  pageNumber: number;
  width: number;
  height: number;
  blob: Blob;
  filename: string;
}

export interface PdfRenderOptions {
  quality?: UploadQualityKey;
  signal?: AbortSignal;
  onProgress?: (current: number, total: number) => void;
}

async function renderPdfToSlideImages(
  file: File,
  progressOrOptions?: ((current: number, total: number) => void) | PdfRenderOptions
): Promise<{ title: string; pages: RenderedPdfSlidePage[]; totalBytes: number }> {
  const opts: PdfRenderOptions =
    typeof progressOrOptions === 'function' ? { onProgress: progressOrOptions } : progressOrOptions || {};
  const preset = getQualityPreset(opts.quality);
  const signal = opts.signal;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;

  throwIfAborted(signal);
  const buffer = await file.arrayBuffer();
  throwIfAborted(signal);

  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
  const onAbortLoad = () => {
    try {
      loadingTask.destroy();
    } catch {
      // ignore destroy error
    }
  };
  if (signal) signal.addEventListener('abort', onAbortLoad, { once: true });

  let pdf: any;
  try {
    pdf = await loadingTask.promise;
  } finally {
    if (signal) signal.removeEventListener('abort', onAbortLoad);
  }
  throwIfAborted(signal);

  const totalPages = Math.min(60, Math.max(0, pdf.numPages || 0));
  if (totalPages === 0) {
    throw new Error('This PDF file does not contain any readable pages.');
  }

  const baseName =
    String(file.name || 'Imported Slides')
      .replace(/\.pdf$/i, '')
      .trim()
      .slice(0, 120) || 'Imported PDF Slides';

  const pages: RenderedPdfSlidePage[] = [];
  let totalBytes = 0;

  try {
    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      throwIfAborted(signal);
      if (onProgress) {
        onProgress(pageNum, totalPages);
      }
      const page = await pdf.getPage(pageNum);
      throwIfAborted(signal);

      const unscaledViewport = page.getViewport({ scale: 1 });
      const targetWidth = preset.pdfTargetWidth;
      const scale = Math.min(2.2, Math.max(0.75, targetWidth / Math.max(1, unscaledViewport.width)));
      const viewport = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Could not initialize 2D canvas to render PDF page.');
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      let blob: Blob;
      try {
        await page.render({ canvasContext: ctx, viewport, canvas } as any).promise;
        throwIfAborted(signal);

        blob = await new Promise((resolve, reject) => {
          canvas.toBlob(
            (b) => {
              if (b && b.type === 'image/webp') return resolve(b);
              canvas.toBlob(
                (jpegBlob) => {
                  if (jpegBlob) return resolve(jpegBlob);
                  canvas.toBlob(
                    (pngBlob) => {
                      if (pngBlob) resolve(pngBlob);
                      else reject(new Error(`Failed to encode PDF page ${pageNum}.`));
                    },
                    'image/png'
                  );
                },
                'image/jpeg',
                preset.webpQuality
              );
            },
            'image/webp',
            preset.webpQuality
          );
        });
      } finally {
        const w = canvas.width;
        const h = canvas.height;
        if (!pages.length || w > 0) {
          // store width/height before clearing canvas memory
          (canvas as any).__savedW = w;
          (canvas as any).__savedH = h;
        }
        canvas.width = 0;
        canvas.height = 0;
      }

      const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/jpeg' ? 'jpg' : 'webp';
      totalBytes += blob.size || 0;
      pages.push({
        pageNumber: pageNum,
        width: (canvas as any).__savedW || Math.round(viewport.width),
        height: (canvas as any).__savedH || Math.round(viewport.height),
        blob,
        filename: `pdf-slide-${pageNum}.${ext}`
      });

      if (typeof page.cleanup === 'function') {
        try {
          page.cleanup();
        } catch {
          // ignore cleanup error
        }
      }
    }
  } finally {
    if (typeof pdf?.destroy === 'function') {
      try {
        await pdf.destroy();
      } catch {
        // ignore destroy error
      }
    }
  }

  return { title: baseName, pages, totalBytes };
}

(window as any).LinguaPdfImporter = {
  renderPdfToSlideImages
};
