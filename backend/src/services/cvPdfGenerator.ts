import fs from 'node:fs';
import path from 'node:path';
import type { CandidateProfile } from '../../../shared/types.js';

export interface TailoredCvData {
  headline: string;
  summary: string;
  highlightedSkills: string[];
  experience: Array<{
    role: string;
    company: string;
    period: string;
    highlights: string[];
  }>;
  education: Array<{
    degree: string;
    institution: string;
    year: string;
  }>;
}

function esc(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderTailoredCvHtml(
  profile: CandidateProfile,
  tailored: TailoredCvData,
  lang: 'he' | 'en',
): string {
  const isHe = lang === 'he';
  const dir = isHe ? 'rtl' : 'ltr';
  const sectionTitles = isHe
    ? {
        summary: 'תמצית מקצועית',
        skills: 'יכולות וטכנולוגיות מרכזיות',
        experience: 'ניסיון תעסוקתי',
        education: 'השכלה',
      }
    : {
        summary: 'Professional Summary',
        skills: 'Core Skills & Technologies',
        experience: 'Experience',
        education: 'Education',
      };

  const contactParts = [
    profile.email,
    profile.phone,
    profile.preferences.locations?.[0],
    profile.linkedinUrl,
    profile.githubUrl,
    profile.portfolioUrl,
  ].filter(Boolean);

  return `<!DOCTYPE html>
<html lang="${isHe ? 'he' : 'en'}" dir="${dir}">
<head>
  <meta charset="utf-8" />
  <title>${esc(profile.fullName || 'Curriculum Vitae')} - CV</title>
  <style>
    @page { size: A4; margin: 14mm; }
    * { box-sizing: border-box; }
    body {
      font-family: 'Heebo', 'Rubik', 'Arial', 'Helvetica Neue', sans-serif;
      color: #111827;
      margin: 0;
      padding: 24px;
      line-height: 1.48;
      font-size: 10.5pt;
      background: #ffffff;
    }
    header {
      border-bottom: 2px solid #0f766e;
      padding-bottom: 10px;
      margin-bottom: 14px;
    }
    h1 {
      margin: 0 0 4px 0;
      font-size: 20pt;
      color: #0f172a;
    }
    .headline {
      font-size: 11.5pt;
      font-weight: 600;
      color: #0f766e;
      margin-bottom: 6px;
    }
    .contact {
      font-size: 9.2pt;
      color: #475569;
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
    }
    section {
      margin-bottom: 14px;
    }
    h2 {
      font-size: 11.5pt;
      color: #0f766e;
      text-transform: uppercase;
      letter-spacing: 0.4px;
      border-bottom: 1px solid #e2e8f0;
      padding-bottom: 3px;
      margin: 0 0 8px 0;
    }
    .skills {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .skill-pill {
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      border-radius: 4px;
      padding: 2px 8px;
      font-size: 9.2pt;
    }
    .exp-item {
      margin-bottom: 10px;
    }
    .exp-head {
      display: flex;
      justify-content: space-between;
      font-weight: 700;
      color: #0f172a;
    }
    .exp-period {
      font-weight: 500;
      color: #475569;
      font-size: 9.5pt;
    }
    ul {
      margin: 4px 0 0 0;
      padding-inline-start: 18px;
    }
    li {
      margin-bottom: 3px;
    }
  </style>
</head>
<body>
  <header>
    <h1>${esc(profile.fullName || 'Candidate')}</h1>
    <div class="headline">${esc(tailored.headline || profile.currentTitle)}</div>
    <div class="contact">${contactParts.map((p) => `<span>${esc(p || '')}</span>`).join(' • ')}</div>
  </header>

  ${
    tailored.summary
      ? `<section>
          <h2>${sectionTitles.summary}</h2>
          <p style="margin:0;">${esc(tailored.summary)}</p>
        </section>`
      : ''
  }

  ${
    tailored.highlightedSkills.length > 0
      ? `<section>
          <h2>${sectionTitles.skills}</h2>
          <div class="skills">${tailored.highlightedSkills.map((s) => `<span class="skill-pill">${esc(s)}</span>`).join('')}</div>
        </section>`
      : ''
  }

  ${
    tailored.experience.length > 0
      ? `<section>
          <h2>${sectionTitles.experience}</h2>
          ${tailored.experience
            .map(
              (exp) => `<div class="exp-item">
                <div class="exp-head">
                  <span>${esc(exp.role)} — ${esc(exp.company)}</span>
                  <span class="exp-period">${esc(exp.period)}</span>
                </div>
                ${
                  exp.highlights.length > 0
                    ? `<ul>${exp.highlights.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>`
                    : ''
                }
              </div>`,
            )
            .join('')}
        </section>`
      : ''
  }

  ${
    tailored.education.length > 0
      ? `<section>
          <h2>${sectionTitles.education}</h2>
          ${tailored.education
            .map(
              (ed) => `<div class="exp-item">
                <div class="exp-head">
                  <span>${esc(ed.degree)} — ${esc(ed.institution)}</span>
                  <span class="exp-period">${esc(ed.year)}</span>
                </div>
              </div>`,
            )
            .join('')}
        </section>`
      : ''
  }
</body>
</html>`;
}

export async function generateTailoredCvPdf(
  html: string,
  baseFilename: string,
  tailoredDir: string,
): Promise<{ pdfPath?: string; htmlPath: string; warning?: string }> {
  fs.mkdirSync(tailoredDir, { recursive: true });
  const safeBase = baseFilename.replace(/[^a-zA-Z0-9_-]/g, '_');
  const htmlPath = path.join(tailoredDir, `${safeBase}.html`);
  const pdfPath = path.join(tailoredDir, `${safeBase}.pdf`);
  fs.writeFileSync(htmlPath, html, 'utf-8');

  try {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(html, { waitUntil: 'load' });
      await page.pdf({
        path: pdfPath,
        format: 'A4',
        printBackground: true,
        margin: { top: '10mm', right: '10mm', bottom: '10mm', left: '10mm' },
      });
      return { pdfPath, htmlPath };
    } finally {
      await browser.close();
    }
  } catch (err) {
    return {
      htmlPath,
      warning: `יצוא PDF אוטומטי דרך Chromium לא זמין כרגע (${err instanceof Error ? err.message : 'unknown'}). נשמר קובץ HTML מוכן להדפסה.`,
    };
  }
}
