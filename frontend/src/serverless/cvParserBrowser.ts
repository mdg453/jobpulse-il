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

export async function extractTextFromCvBrowser(file: File): Promise<{ text: string; language: 'he' | 'en' }> {
  const lower = file.name.toLowerCase();
  let raw = '';

  if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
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
    throw new Error('לא הצלחנו לחלץ טקסט מקובץ קורות החיים. נסה קובץ PDF טקסטואלי, DOCX או TXT.');
  }

  return {
    text: normalized,
    language: detectLanguageBrowser(normalized),
  };
}
