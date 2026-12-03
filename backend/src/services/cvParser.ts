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

export async function extractTextFromCv(
  buffer: Buffer,
  filename: string,
  mimetype?: string,
): Promise<ParsedCvTextResult> {
  const lower = filename.toLowerCase();
  let raw = '';

  if (lower.endsWith('.pdf') || mimetype === 'application/pdf') {
    const result = await extractText(new Uint8Array(buffer), { mergePages: true });
    raw = Array.isArray(result.text) ? result.text.join('\n') : String(result.text || '');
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
    throw new Error('לא הצלחנו לחלץ טקסט מקובץ קורות החיים. נסה קובץ PDF טקסטואלי, DOCX או TXT.');
  }

  return {
    text: normalized,
    language: detectLanguage(normalized),
  };
}
