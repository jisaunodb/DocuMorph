/**
 * Browser-native Mozilla PDF.js (pdfjs-dist) renderer & text extractor.
 * Renders REAL pixel-perfect PDF pages (including Bengali/Unicode fonts, tables,
 * logos, signatures, borders, and exact page rotation) directly on HTML5 <canvas>.
 * Uses locally hosted worker, CMaps, and standard fonts under /pdfjs/ for zero CDN
 * dependency and 100% reliability on Vercel.
 */

let pdfjsLibPromise: Promise<typeof import('pdfjs-dist')> | null = null;

async function getPdfJs() {
  if (!pdfjsLibPromise) {
    pdfjsLibPromise = import('pdfjs-dist').then((lib) => {
      if (lib.GlobalWorkerOptions) {
        lib.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';
      }
      return lib;
    });
  }
  return pdfjsLibPromise;
}

async function toUint8Array(source: File | Blob | ArrayBuffer | Uint8Array | string): Promise<Uint8Array> {
  if (source instanceof Uint8Array) {
    return source;
  }
  if (source instanceof ArrayBuffer) {
    return new Uint8Array(source);
  }
  if (typeof source === 'string') {
    if (source.startsWith('data:')) {
      const base64 = source.split(',')[1] || '';
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    }
    const res = await fetch(source);
    if (!res.ok) throw new Error(`Failed to fetch PDF (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }
  return new Uint8Array(await source.arrayBuffer());
}

export interface RenderedPdfPage {
  dataUrl: string;
  width: number;
  height: number;
  totalPages: number;
  pageNumber: number;
  mimeType: 'image/jpeg' | 'image/png';
  fileSize: number;
}

export async function renderPdfPageToDataUrl(
  source: File | Blob | ArrayBuffer | Uint8Array | string,
  options: {
    pageNumber?: number;
    format?: 'jpg' | 'png';
    scale?: number;
    quality?: number;
  } = {}
): Promise<RenderedPdfPage> {
  const pdfjs = await getPdfJs();
  const data = await toUint8Array(source);
  const pageNumber = options.pageNumber || 1;
  const format = options.format || 'jpg';
  const scale = options.scale || 2;
  const quality = options.quality ?? 0.92;
  const mimeType: 'image/jpeg' | 'image/png' = format === 'png' ? 'image/png' : 'image/jpeg';

  const loadingTask = pdfjs.getDocument({
    data,
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    useSystemFonts: true,
  });

  const pdf = await loadingTask.promise;
  try {
    const safePage = Math.max(1, Math.min(pageNumber, pdf.numPages));
    const page = await pdf.getPage(safePage);

    // PDF.js automatically applies the page's exact /Rotate value (0, 90, 180, 270)
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));

    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable.');

    // Crisp white paper background (prevents black background on JPEG export)
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport,
      canvas,
    } as any).promise;

    const dataUrl = canvas.toDataURL(mimeType, mimeType === 'image/jpeg' ? quality : undefined);
    const base64Part = dataUrl.split(',')[1] || '';
    const fileSize = Math.floor((base64Part.length * 3) / 4);

    return {
      dataUrl,
      width: canvas.width,
      height: canvas.height,
      totalPages: pdf.numPages,
      pageNumber: safePage,
      mimeType,
      fileSize,
    };
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}

export async function renderAllPdfPagesToDataUrls(
  source: File | Blob | ArrayBuffer | Uint8Array | string,
  options: {
    format?: 'jpg' | 'png';
    scale?: number;
    quality?: number;
    maxPages?: number;
  } = {}
): Promise<RenderedPdfPage[]> {
  const pdfjs = await getPdfJs();
  const data = await toUint8Array(source);
  const format = options.format || 'jpg';
  const scale = options.scale || 2;
  const quality = options.quality ?? 0.92;
  const maxPages = options.maxPages || 15;
  const mimeType: 'image/jpeg' | 'image/png' = format === 'png' ? 'image/png' : 'image/jpeg';

  const loadingTask = pdfjs.getDocument({
    data,
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    useSystemFonts: true,
  });

  const pdf = await loadingTask.promise;
  const results: RenderedPdfPage[] = [];
  try {
    const count = Math.min(pdf.numPages, maxPages);
    for (let p = 1; p <= count; p++) {
      const page = await pdf.getPage(p);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));

      const ctx = canvas.getContext('2d');
      if (!ctx) continue;

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvasContext: ctx,
        viewport,
        canvas,
      } as any).promise;

      const dataUrl = canvas.toDataURL(mimeType, mimeType === 'image/jpeg' ? quality : undefined);
      const base64Part = dataUrl.split(',')[1] || '';
      const fileSize = Math.floor((base64Part.length * 3) / 4);

      results.push({
        dataUrl,
        width: canvas.width,
        height: canvas.height,
        totalPages: pdf.numPages,
        pageNumber: p,
        mimeType,
        fileSize,
      });
    }
    return results;
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}

export async function extractPdfTextClient(
  source: File | Blob | ArrayBuffer | Uint8Array | string,
  includePageHeaders = true
): Promise<string> {
  const pdfjs = await getPdfJs();
  const data = await toUint8Array(source);

  const loadingTask = pdfjs.getDocument({
    data,
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    useSystemFonts: true,
  });

  const pdf = await loadingTask.promise;
  try {
    const pages: string[] = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      const lines: string[] = [];
      let currentLine = '';

      for (const item of content.items as any[]) {
        if (!item || typeof item.str !== 'string') continue;
        const cleanStr = item.str.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFD]/g, '');
        if (cleanStr) {
          currentLine += (currentLine && !currentLine.endsWith(' ') && !cleanStr.startsWith(' ') ? ' ' : '') + cleanStr;
        }
        if (item.hasEOL) {
          if (currentLine.trim()) lines.push(currentLine.trim());
          currentLine = '';
        }
      }
      if (currentLine.trim()) lines.push(currentLine.trim());

      const pageText = lines.join('\n').trim();
      if (pageText) {
        pages.push(includePageHeaders ? `--- Page ${p} ---\n${pageText}` : pageText);
      }
    }
    return pages.join('\n\n').trim();
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}

export function downloadDataUrl(dataUrl: string, fileName: string) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}
