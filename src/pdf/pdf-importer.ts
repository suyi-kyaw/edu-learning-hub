import * as pdfjsLib from 'pdfjs-dist';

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

async function renderPdfToSlideImages(
  file: File,
  onProgress?: (current: number, total: number) => void
): Promise<{ title: string; pages: RenderedPdfSlidePage[] }> {
  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;
  const totalPages = Math.min(60, Math.max(0, pdf.numPages || 0));
  if (totalPages === 0) {
    throw new Error('This PDF file does not contain any readable pages.');
  }

  const baseName = String(file.name || 'Imported Slides')
    .replace(/\.pdf$/i, '')
    .trim()
    .slice(0, 120) || 'Imported PDF Slides';

  const pages: RenderedPdfSlidePage[] = [];
  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    if (typeof onProgress === 'function') {
      onProgress(pageNum, totalPages);
    }
    const page = await pdf.getPage(pageNum);
    const unscaledViewport = page.getViewport({ scale: 1 });
    const targetWidth = 1280;
    const scale = Math.min(2.2, Math.max(0.8, targetWidth / Math.max(1, unscaledViewport.width)));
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

    await page.render({ canvasContext: ctx, viewport, canvas } as any).promise;

    const blob: Blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (b) => {
          if (b) return resolve(b);
          canvas.toBlob(
            (pngBlob) => {
              if (pngBlob) resolve(pngBlob);
              else reject(new Error(`Failed to encode PDF page ${pageNum}.`));
            },
            'image/png'
          );
        },
        'image/webp',
        0.88
      );
    });

    const ext = blob.type === 'image/png' ? 'png' : 'webp';
    pages.push({
      pageNumber: pageNum,
      width: canvas.width,
      height: canvas.height,
      blob,
      filename: `pdf-slide-${pageNum}.${ext}`
    });
  }

  return { title: baseName, pages };
}

(window as any).LinguaPdfImporter = {
  renderPdfToSlideImages
};
