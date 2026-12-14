import mammoth from 'mammoth';
import * as pdfjsLib from 'pdfjs-dist';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

export function detectLanguageBrowser(text: string): 'he' | 'en' {
  const heMatches = text.match(/[\u0590-\u05FF]/g)?.length ?? 0;
  const latinMatches = text.match(/[A-Za-z]/g)?.length ?? 0;
  return heMatches > Math.max(15, latinMatches * 0.25) ? 'he' : 'en';
}

export function inferImageOrPdfMimeBrowser(file: File): string | null {
  const lower = file.name.toLowerCase();
  const mt = (file.type || '').toLowerCase();
  if (lower.endsWith('.pdf') || mt === 'application/pdf') return 'application/pdf';
  if (lower.endsWith('.png') || mt === 'image/png') return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg') || mt === 'image/jpeg') return 'image/jpeg';
  if (lower.endsWith('.webp') || mt === 'image/webp') return 'image/webp';
  return null;
}

async function renderPdfPagesToCanvases(
  doc: pdfjsLib.PDFDocumentProxy,
  maxPages = 4,
  scale = 2.5,
): Promise<HTMLCanvasElement[]> {
  const canvases: HTMLCanvasElement[] = [];
  const count = Math.min(doc.numPages, maxPages);
  for (let i = 1; i <= count; i++) {
    const page = await doc.getPage(i);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport, background: '#ffffff' }).promise;
    canvases.push(canvas);
  }
  return canvases;
}

async function runLocalBrowserOcr(
  sources: Array<HTMLCanvasElement | File>,
  onProgress?: (msg: string) => void,
): Promise<string> {
  if (sources.length === 0) return '';
  onProgress?.('טוען מנוע OCR מקומי בעברית ובאנגלית לדפדפן...');
  const tesseractMod = (await import('tesseract.js')) as {
    createWorker?: typeof import('tesseract.js').createWorker;
    default?: { createWorker?: typeof import('tesseract.js').createWorker };
  };
  const createWorker = tesseractMod.createWorker || tesseractMod.default?.createWorker;
  if (!createWorker) {
    throw new Error('מנוע ה-OCR המקומי בדפדפן לא נטען כראוי.');
  }
  let pageIdx = 0;
  const totalPages = sources.length;
  const worker = await createWorker(['heb', 'eng'], undefined, {
    logger: (m) => {
      if (!onProgress) return;
      if (m.status === 'loading language traineddata') {
        onProgress('מוריד מודל OCR בעברית ואנגלית (פעם ראשונה בלבד)...');
      } else if (m.status === 'recognizing text') {
        const pct = Math.min(100, Math.round((m.progress || 0) * 100));
        onProgress(`מפענח טקסט ב-OCR מקומי (עמוד ${pageIdx}/${totalPages}): ${pct}%`);
      }
    },
  });

  try {
    const texts: string[] = [];
    for (let i = 0; i < sources.length; i++) {
      pageIdx = i + 1;
      const { data } = await worker.recognize(sources[i]);
      if (data?.text?.trim()) {
        texts.push(data.text.trim());
      }
    }
    return texts.join('\n\n');
  } finally {
    await worker.terminate().catch(() => undefined);
  }
}

function isReadableTextLayer(text: string): boolean {
  const compact = text.replace(/\s+/g, '');
  if (compact.length < 30) return false;
  const replacementCount = (compact.match(/\uFFFD/g) || []).length;
  if (replacementCount / compact.length > 0.1) return false;
  const readableChars = (compact.match(/[a-zA-Z0-9\u0590-\u05FF]/g) || []).length;
  return readableChars >= 20;
}

export async function extractTextFromCvBrowser(
  file: File,
  ocrFallback?: (file: File, mimeType: string) => Promise<string>,
  onProgress?: (msg: string) => void,
): Promise<{ text: string; language: 'he' | 'en' }> {
  const lower = file.name.toLowerCase();
  const binaryMime = inferImageOrPdfMimeBrowser(file);
  let raw = '';

  if (binaryMime && binaryMime.startsWith('image/')) {
    if (ocrFallback) {
      onProgress?.('מפענח תמונת קורות חיים באמצעות Gemini AI OCR...');
      try {
        raw = await ocrFallback(file, binaryMime);
      } catch (err) {
        console.warn('[CV OCR] Gemini image OCR failed, falling back to local browser OCR:', err);
      }
    }
    if (raw.replace(/\s+/g, '').length < 20) {
      raw = await runLocalBrowserOcr([file], onProgress);
    }
  } else if (binaryMime === 'application/pdf') {
    let doc: pdfjsLib.PDFDocumentProxy | null = null;
    let pdfOpenError = '';
    try {
      const buffer = await file.arrayBuffer();
      doc = await pdfjsLib.getDocument({ data: new Uint8Array(buffer) }).promise;
      const pages: string[] = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const content = await page.getTextContent();
        const strings = content.items.map((item) => ('str' in item ? item.str : '')).filter(Boolean);
        pages.push(strings.join(' '));
      }
      raw = pages.join('\n');
    } catch (err) {
      pdfOpenError = err instanceof Error ? err.message : String(err);
      console.warn('[CV PDF] pdf.js getDocument failed:', pdfOpenError);
      raw = '';
    }
    if (!isReadableTextLayer(raw)) {
      if (ocrFallback) {
        onProgress?.('זוהה PDF סרוק / Canva — מפענח באמצעות Gemini AI OCR...');
        try {
          raw = await ocrFallback(file, 'application/pdf');
        } catch (err) {
          console.warn('[CV OCR] Gemini PDF OCR failed, falling back to local browser OCR:', err);
        }
      }
      if (!isReadableTextLayer(raw) && doc) {
        onProgress?.('מכין עמודי PDF לפענוח OCR מקומי בדפדפן...');
        const canvases = await renderPdfPagesToCanvases(doc, 4, 2.5);
        raw = await runLocalBrowserOcr(canvases, onProgress);
      } else if (!isReadableTextLayer(raw) && !doc && !ocrFallback) {
        throw new Error(
          `לא הצלחנו לפתוח את קובץ ה-PDF בדפדפן (${pdfOpenError || 'שגיאת קריאה'}). נסה להזין מפתח Gemini API בהגדרות או להעלות DOCX / צילום מסך PNG.`,
        );
      }
    }
  } else if (
    lower.endsWith('.docx') ||
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const arrayBuffer = await file.arrayBuffer();
    const res = await mammoth.extractRawText({ arrayBuffer });
    raw = res.value || '';
  } else {
    raw = await file.text();
  }

  const normalized = raw
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!normalized) {
    throw new Error(
      'לא הצלחנו לחלץ טקסט מקובץ קורות החיים (גם לאחר ניסיון OCR מקומי בדפדפן). נסה להעלות תמונה ברורה יותר, DOCX, או להזין מפתח Gemini API בהגדרות.',
    );
  }

  return {
    text: normalized,
    language: detectLanguageBrowser(normalized),
  };
}
