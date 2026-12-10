import mammoth from 'mammoth';
import { extractText } from 'unpdf';

export interface ParsedCvTextResult {
  text: string;
  language: 'he' | 'en';
}

export function detectLanguage(text: string): 'he' | 'en' {
  const heMatches = text.match(/[\u0590-\u05FF]/g)?.length ?? 0;
  const latinMatches = text.match(/[A-Za-z]/g)?.length ?? 0;
  return heMatches > Math.max(15, latinMatches * 0.25) ? 'he' : 'en';
}

export function inferImageOrPdfMime(filename: string, mimetype?: string): string | null {
  const lower = filename.toLowerCase();
  const mt = (mimetype || '').toLowerCase();
  if (lower.endsWith('.pdf') || mt === 'application/pdf') return 'application/pdf';
  if (lower.endsWith('.png') || mt === 'image/png') return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg') || mt === 'image/jpeg') return 'image/jpeg';
  if (lower.endsWith('.webp') || mt === 'image/webp') return 'image/webp';
  return null;
}

export async function extractTextFromCv(
  buffer: Buffer,
  filename: string,
  mimetype?: string,
  ocrFallback?: (buf: Buffer, mimeType: string) => Promise<string>,
): Promise<ParsedCvTextResult> {
  const lower = filename.toLowerCase();
  const binaryMime = inferImageOrPdfMime(filename, mimetype);
  let raw = '';

  if (binaryMime && binaryMime.startsWith('image/')) {
    if (!ocrFallback) {
      throw new Error(
        'העלאת תמונת קורות חיים (PNG/JPG) דורשת מפתח Google Gemini API בהגדרות כדי לבצע OCR.',
      );
    }
    raw = await ocrFallback(buffer, binaryMime);
  } else if (binaryMime === 'application/pdf') {
    try {
      const result = await extractText(new Uint8Array(buffer), { mergePages: true });
      raw = Array.isArray(result.text) ? result.text.join('\n') : String(result.text || '');
    } catch {
      raw = '';
    }
    if (raw.replace(/\s+/g, '').length < 30 && ocrFallback) {
      raw = await ocrFallback(buffer, 'application/pdf');
    }
  } else if (
    lower.endsWith('.docx') ||
    mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const result = await mammoth.extractRawText({ buffer });
    raw = result.value || '';
  } else {
    raw = buffer.toString('utf-8');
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
    language: detectLanguage(normalized),
  };
}
