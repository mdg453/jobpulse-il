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

export async function extractTextFromCvBrowser(
  file: File,
  ocrFallback?: (file: File, mimeType: string) => Promise<string>,
): Promise<{ text: string; language: 'he' | 'en' }> {
  const lower = file.name.toLowerCase();
  const binaryMime = inferImageOrPdfMimeBrowser(file);
  let raw = '';

  if (binaryMime && binaryMime.startsWith('image/')) {
    if (!ocrFallback) {
      throw new Error(
        'העלאת תמונת קורות חיים (PNG/JPG) דורשת מפתח Google Gemini API בהגדרות כדי לבצע OCR.',
      );
    }
    raw = await ocrFallback(file, binaryMime);
  } else if (binaryMime === 'application/pdf') {
    try {
      const buffer = await file.arrayBuffer();
      const doc = await pdfjsLib.getDocument({ data: new Uint8Array(buffer) }).promise;
      const pages: string[] = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const content = await page.getTextContent();
        const strings = content.items.map((item) => ('str' in item ? item.str : '')).filter(Boolean);
        pages.push(strings.join(' '));
      }
      raw = pages.join('\n');
    } catch {
      raw = '';
    }
    if (raw.replace(/\s+/g, '').length < 30 && ocrFallback) {
      raw = await ocrFallback(file, 'application/pdf');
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
      'קובץ קורות החיים הוא PDF סרוק / תמונה (למשל מ-Canva) ללא שכבת טקסט. כדי לקרוא אותו אוטומטית (OCR), הזן מפתח Google Gemini API חינמי בהגדרות — או העלה PDF טקסטואלי / DOCX.',
    );
  }

  return {
    text: normalized,
    language: detectLanguageBrowser(normalized),
  };
}
