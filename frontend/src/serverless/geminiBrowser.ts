import {
  GEMINI_MODEL_OPTIONS,
  type ApplicationPack,
  type CandidatePreferences,
  type CandidateProfile,
  type ChatMessage,
  type ClarifyingQuestion,
  type GeminiModelOption,
  type JobPosting,
  type ScreeningAnswer,
  type WorkModel,
} from '../../../shared/types';
import { detectLanguageBrowser } from './cvParserBrowser';

function genId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function extractJsonString(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  const firstBrace = trimmed.indexOf('{');
  const firstBracket = trimmed.indexOf('[');
  let start = -1;
  if (firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket)) start = firstBrace;
  else if (firstBracket !== -1) start = firstBracket;
  if (start > 0) return trimmed.slice(start);
  return trimmed;
}

const DEFAULT_BROWSER_GEMINI_MODEL = 'gemini-4-hydrogen';

function getModelCandidates(preferred?: string): string[] {
  const p = (preferred || DEFAULT_BROWSER_GEMINI_MODEL).trim();
  return Array.from(
    new Set([
      p,
      'gemini-4-hydrogen',
      'gemini-3.8-flash',
      'gemini-3.7-flash',
      'gemini-3.5-flash-lite',
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
    ]),
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithAbort(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function listAvailableGeminiModelsBrowser(apiKey: string): Promise<GeminiModelOption[]> {
  const map = new Map<string, GeminiModelOption>(GEMINI_MODEL_OPTIONS.map((m) => [m.id, m]));
  if (!apiKey.trim()) return Array.from(map.values());

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey.trim())}`,
    );
    if (res.ok) {
      const data = (await res.json()) as {
        models?: Array<{ name?: string; displayName?: string; supportedGenerationMethods?: string[] }>;
      };
      for (const m of data.models || []) {
        const id = (m.name || '').replace(/^models\//, '');
        if (!id || !id.includes('gemini')) continue;
        if (m.supportedGenerationMethods && !m.supportedGenerationMethods.includes('generateContent')) continue;
        if (!map.has(id)) {
          map.set(id, { id, label: m.displayName ? `${m.displayName} (${id})` : id });
        }
      }
    }
  } catch {
    // keep curated list
  }
  return Array.from(map.values());
}

function getEndpointCandidates(
  apiKey: string,
  model: string,
): Array<{ url: string; mode: 'vertex_express' | 'ai_studio' }> {
  const m = encodeURIComponent(model || DEFAULT_BROWSER_GEMINI_MODEL);
  const k = encodeURIComponent(apiKey.trim());
  const vertexExpress = {
    url: `https://aiplatform.googleapis.com/v1/publishers/google/models/${m}:generateContent?key=${k}`,
    mode: 'vertex_express' as const,
  };
  const aiStudio = {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${k}`,
    mode: 'ai_studio' as const,
  };
  return apiKey.trim().startsWith('AQ.') ? [vertexExpress, aiStudio] : [aiStudio];
}

async function callGeminiRestJson<T>(apiKey: string, model: string, prompt: string): Promise<T> {
  const models = getModelCandidates(model);
  let lastErrorText = '';

  for (const m of models) {
    const candidates = getEndpointCandidates(apiKey, m);
    for (const candidate of candidates) {
      let lastStatus = 0;
      for (let retry = 0; retry < 2; retry++) {
        let res: Response;
        try {
          res = await fetchWithAbort(
            candidate.url,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                contents: [{ role: 'user', parts: [{ text: prompt }] }],
                generationConfig: {
                  responseMimeType: 'application/json',
                  temperature: 0.25,
                },
              }),
            },
            25_000,
          );
        } catch (err) {
          lastErrorText = err instanceof Error ? err.message : String(err);
          break;
        }

        if (res.ok) {
          const json = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const text = json.candidates?.[0]?.content?.parts?.[0]?.text || '';
          return JSON.parse(extractJsonString(text)) as T;
        }

        lastStatus = res.status;
        const errText = await res.text().catch(() => '');
        lastErrorText = `Gemini HTTP ${res.status}: ${errText.slice(0, 200)}`;
        if ([429, 500, 502, 503, 504].includes(res.status) && retry === 0) {
          await sleep(1200);
          continue;
        }
        break;
      }

      if (![400, 401, 403, 404].includes(lastStatus)) {
        // Transient error on this model (e.g. 503 high demand) -> try next model in fallback chain
        break;
      }
    }
  }

  throw new Error(lastErrorText || 'Gemini request failed');
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

const CV_OCR_PROMPT_BROWSER = `חלץ את כל הטקסט מתוך קובץ קורות החיים המצורף (PDF סרוק/תמונה או עיצוב Canva), במדויק מילה במילה בעברית ובאנגלית כפי שהוא מופיע במסמך.
שמור על הפרדת עמודות ושורות ברורה (שם מלא, פרטי קשר, תקציר, השכלה, ניסיון, מיומנויות, התנדבות, שפות).
אל תמציא פרטים ואל תדלג על מספרים, אימייל או טלפון. החזר אך ורק את הטקסט המחולץ כטקסט נקי (ללא עטיפת markdown).`;

export async function ocrCvWithGeminiBrowser(
  file: File,
  mimeType: string,
  apiKey: string,
  model: string,
): Promise<string> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    throw new Error(
      'קובץ קורות החיים הוא PDF סרוק / תמונה (למשל מ-Canva) ללא שכבת טקסט. כדי לקרוא אותו אוטומטית (OCR), הזן מפתח Google Gemini API חינמי במסך ההגדרות — או העלה PDF טקסטואלי / DOCX.',
    );
  }

  const base64 = arrayBufferToBase64(await file.arrayBuffer());
  const models = getModelCandidates(model);
  let lastErrorText = '';

  for (const m of models) {
    const candidates = getEndpointCandidates(trimmed, m);
    for (const candidate of candidates) {
      let lastStatus = 0;
      for (let retry = 0; retry < 2; retry++) {
        let res: Response;
        try {
          res = await fetchWithAbort(
            candidate.url,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                contents: [
                  {
                    role: 'user',
                    parts: [
                      { inline_data: { mime_type: mimeType, data: base64 } },
                      { text: CV_OCR_PROMPT_BROWSER },
                    ],
                  },
                ],
                generationConfig: { temperature: 0.1 },
              }),
            },
            35_000,
          );
        } catch (err) {
          lastErrorText = err instanceof Error ? err.message : String(err);
          break;
        }

        if (res.ok) {
          const json = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const text = (json.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
          if (text) return text;
        }

        lastStatus = res.status;
        const errText = await res.text().catch(() => '');
        lastErrorText = `Gemini OCR HTTP ${res.status}: ${errText.slice(0, 200)}`;
        if ([429, 500, 502, 503, 504].includes(res.status) && retry === 0) {
          await sleep(1200);
          continue;
        }
        break;
      }

      if (![400, 401, 403, 404].includes(lastStatus)) {
        break;
      }
    }
  }

  throw new Error(lastErrorText || 'שגיאה בקריאת קובץ קורות החיים הסרוק באמצעות Gemini OCR');
}

export async function testGeminiConnectionBrowser(
  apiKey: string,
  model: string,
): Promise<{ ok: boolean; mode?: 'vertex_express' | 'ai_studio'; model: string; error?: string }> {
  const trimmed = apiKey.trim();
  const models = getModelCandidates(model);
  if (!trimmed) {
    return { ok: false, model: models[0], error: 'לא הוזן מפתח Gemini API.' };
  }

  let lastErr = '';
  for (const m of models) {
    const candidates = getEndpointCandidates(trimmed, m);
    for (const candidate of candidates) {
      try {
        const res = await fetchWithAbort(
          candidate.url,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: 'Reply with JSON: {"ok": true}' }] }],
              generationConfig: { responseMimeType: 'application/json', temperature: 0 },
            }),
          },
          15_000,
        );
        if (res.ok) {
          return { ok: true, mode: candidate.mode, model: m };
        }
        const errText = await res.text().catch(() => '');
        lastErr = `HTTP ${res.status}: ${errText.slice(0, 220)}`;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }
  }
  return { ok: false, model: models[0], error: lastErr || 'חיבור ל-Gemini נכשל.' };
}

function buildFallbackQuestions(profile: CandidateProfile): ClarifyingQuestion[] {
  const now = new Date().toISOString();
  const qs: ClarifyingQuestion[] = [];
  if (!profile.preferences.salaryMinNis) {
    qs.push({
      id: genId(),
      fieldKey: 'salaryMinNis',
      questionHe: 'מהן ציפיות השכר החודשיות שלך ברוטו (בש"ח)?',
      reasonHe: 'השכר לא מופיע בקו"ח וזהו נתון קריטי לסינון משרות ולטפסי הגשה.',
      inputType: 'select',
      suggestedOptions: ['15,000-22,000', '22,000-30,000', '30,000-40,000', '40,000+'],
      createdAt: now,
    });
  }
  if (profile.preferences.workModels.length === 0) {
    qs.push({
      id: genId(),
      fieldKey: 'workModels',
      questionHe: 'מהו מודל העבודה המועדף עליך?',
      reasonHe: 'כדי לסנן נכון בין משרות היברידיות, מרחוק או מהמשרד.',
      inputType: 'multiselect',
      suggestedOptions: ['היברידי', 'מרחוק (Remote)', 'משרד מלא'],
      createdAt: now,
    });
  }
  if (profile.preferences.locations.length === 0) {
    qs.push({
      id: genId(),
      fieldKey: 'locations',
      questionHe: 'באילו אזורים בארץ תרצה/י לעבוד?',
      reasonHe: 'קורות החיים לא מציינים במפורש גבולות גיאוגרפיים להגעה למשרד.',
      inputType: 'multiselect',
      suggestedOptions: ['תל אביב והמרכז', 'הרצליה / רעננה / השרון', 'ירושלים', 'חיפה והצפון', 'באר שבע והדרום'],
      createdAt: now,
    });
  }
  if (!profile.preferences.noticePeriod) {
    qs.push({
      id: genId(),
      fieldKey: 'noticePeriod',
      questionHe: 'מהי זמינותך לתחילת עבודה / תקופת הודעה מוקדמת?',
      reasonHe: 'רוב מערכות הגיוס שואלות זאת כשאלת חובה.',
      inputType: 'select',
      suggestedOptions: ['מיידית', 'שבועיים', 'חודש', 'חודשיים+'],
      createdAt: now,
    });
  }
  qs.push({
    id: genId(),
    fieldKey: 'blockedCompanies',
    questionHe: 'האם יש חברות או תחומים שתרצה/י שנחסום לחלוטין (למשל מקום העבודה הנוכחי או הימורים)?',
    reasonHe: 'כדי למנוע הצגת משרות או הגשה למקום העבודה הנוכחי.',
    inputType: 'text',
    suggestedOptions: ['אין מגבלות', 'ללא הימורים/אדטק', 'ללא רילוקיישן'],
    createdAt: now,
  });
  return qs;
}

function heuristicParseCv(rawCvText: string, filename: string, language: 'he' | 'en'): {
  profile: CandidateProfile;
  questions: ClarifyingQuestion[];
} {
  const emailMatch = rawCvText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  const phoneMatch = rawCvText.match(/(?:\+972|0)[-\s]?5\d[-\s]?\d{3}[-\s]?\d{3,4}/);
  const linkedinMatch = rawCvText.match(/https?:\/\/(?:www\.)?linkedin\.com\/in\/[^\s)]+/i);
  const githubMatch = rawCvText.match(/https?:\/\/(?:www\.)?github\.com\/[^\s)]+/i);

  const commonDomainsAndSkills = [
    'TypeScript', 'JavaScript', 'React', 'Node.js', 'Python', 'Java', 'Go', 'C#', 'C++',
    'AWS', 'GCP', 'Azure', 'Kubernetes', 'Docker', 'PostgreSQL', 'MongoDB', 'Redis',
    'SQL', 'GraphQL', 'Next.js', 'FastAPI', 'Django', 'Spring', 'Terraform', 'CI/CD',
    'Machine Learning', 'LLM', 'Product Management', 'QA', 'Playwright', 'Cybersecurity',
    'Western blot', 'Real-Time PCR', 'PCR', 'GraphPad Prism', 'SPSS', 'Excel',
    'פסיכולוגיה רפואית', 'פסיכולוגיה מחקרית', 'פסיכולוגיה קלינית', 'פסיכולוגיה תעסוקתית',
    'נוירופסיכולוגיה', 'פסיכולוגיה', 'מחקר', 'מעבדה', 'ביולוגיה', 'אונקולוגיה',
    'בריאות הנפש', 'טיפול', 'אבחון', 'משאבי אנוש', 'גיוס', 'חינוך', 'עבודה סוציאלית',
    'שיווק', 'פיננסים', 'ניהול פרויקטים', 'ניתוח נתונים',
  ];
  const lower = rawCvText.toLowerCase();
  const skills = commonDomainsAndSkills.filter((s) => lower.includes(s.toLowerCase()));
  const heTerms = skills.filter((s) => /[\u0590-\u05FF]/.test(s)).slice(0, 4);
  const enTerms = skills.filter((s) => !/[\u0590-\u05FF]/.test(s)).slice(0, 4);
  const lines = rawCvText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 2 && l.length < 70);
  const firstLine = lines[0] || 'מועמד/ת';
  const candidateTitleLine = lines
    .slice(1)
    .find(
      (l) =>
        !l.includes('@') &&
        !/(?:\+972|0)[-\s]?5\d/.test(l) &&
        !/https?:\/\//i.test(l) &&
        l.length >= 3 &&
        l.length <= 70,
    );

  const targetRoles = Array.from(
    new Set([
      ...heTerms.slice(0, 2),
      ...enTerms.slice(0, 2),
      ...(candidateTitleLine ? [candidateTitleLine] : []),
    ]),
  ).slice(0, 4);

  const profile: CandidateProfile = {
    rawCvText,
    cvFilename: filename,
    cvLanguage: language,
    fullName: firstLine,
    email: emailMatch?.[0] || '',
    phone: phoneMatch?.[0] || '',
    linkedinUrl: linkedinMatch?.[0] || '',
    githubUrl: githubMatch?.[0] || '',
    portfolioUrl: '',
    currentTitle: heTerms[0] || (skills.length > 0 ? `${skills.slice(0, 2).join(' / ')}` : candidateTitleLine || ''),
    skills,
    summary: rawCvText.slice(0, 420),
    experience: [],
    education: [],
    preferences: {
      targetRoles,
      searchQueriesHe: heTerms,
      searchQueriesEn: enTerms,
      matchKeywords: Array.from(new Set([...skills, ...(candidateTitleLine ? [candidateTitleLine] : [])])),
      seniority: '',
      workModels: [],
      locations: [],
      languages: language === 'he' ? ['עברית', 'אנגלית'] : ['אנגלית', 'עברית'],
      blockedCompanies: [],
      preferredIndustries: [],
      dealBreakers: [],
    },
    updatedAt: new Date().toISOString(),
  };

  return { profile, questions: buildFallbackQuestions(profile) };
}

export async function parseCvAndFindGapsBrowser(
  rawCvText: string,
  filename: string,
  language: 'he' | 'en',
  apiKey: string,
  model: string,
): Promise<{ profile: CandidateProfile; questions: ClarifyingQuestion[]; usedFallback: boolean }> {
  if (!apiKey.trim()) {
    return { ...heuristicParseCv(rawCvText, filename, language), usedFallback: true };
  }

  interface GeminiCvResponse {
    fullName: string;
    email: string;
    phone: string;
    linkedinUrl: string;
    githubUrl: string;
    portfolioUrl: string;
    currentTitle: string;
    yearsOfExperience?: number;
    summary: string;
    skills: string[];
    experience: Array<{ role: string; company: string; period: string; highlights: string[] }>;
    education: Array<{ degree: string; institution: string; year: string }>;
    inferredPreferences: {
      targetRoles: string[];
      searchQueriesHe?: string[];
      searchQueriesEn?: string[];
      matchKeywords?: string[];
      seniority: string;
      workModels: WorkModel[];
      locations: string[];
      languages: string[];
    };
    clarifyingQuestions: Array<{
      fieldKey: string;
      questionHe: string;
      reasonHe: string;
      inputType: 'text' | 'select' | 'multiselect' | 'number_range';
      suggestedOptions: string[];
    }>;
  }

  const prompt = `אתה יועץ קריירה ומגייס בכיר בישראל בכל התחומים (הייטק, פסיכולוגיה, משאבי אנוש, חינוך, פיננסים, משפטים, שיווק, עיצוב, תפעול, בריאות ועוד).
חלץ במדויק את כל הפרטים הקיימים בקורות החיים (אל תמציא כלום!).
בנוסף:
1. הפק מונחי חיפוש קצרים ללוחות דרושים בישראל ובעולם (גם בעברית וגם באנגלית) ומילות מפתח דו-לשוניות:
   - searchQueriesHe: 2-4 ביטויי חיפוש קצרים בעברית (1-3 מילים כל אחד — לעולם לא משפטים ארוכים).
   - searchQueriesEn: 2-4 ביטויי חיפוש קצרים באנגלית (1-3 מילים כל אחד).
   - matchKeywords: 12-25 מילות מפתח מקצועיות דו-לשוניות (בעברית ובאנגלית) של תפקידים קרובים, מיומנויות ומילים נרדפות.
2. בדוק מה חסר או לא ברור בקורות החיים כדי שנוכל להחליט אילו משרות מ-24 השעות האחרונות רלוונטיות ולמלא טפסי הגשה (שכר ברוטו, היברידי/מרחוק/משרד, אזורים בארץ, בכירות, הודעה מוקדמת, חברות חסומות, קישורי LinkedIn/Portfolio אם חסרים).
שאל אך ורק על מה שלא מופיע בבירור בקורות החיים. נסח 5-8 שאלות ממוקדות בעברית עם הצעות תשובה מהירות (suggestedOptions).

קורות חיים:
"""
${rawCvText.slice(0, 18000)}
"""

החזר JSON תקין במבנה:
{
  "fullName": "string",
  "email": "string",
  "phone": "string",
  "linkedinUrl": "string",
  "githubUrl": "string",
  "portfolioUrl": "string",
  "currentTitle": "string",
  "yearsOfExperience": number | null,
  "summary": "string",
  "skills": ["string"],
  "experience": [{"role": "string", "company": "string", "period": "string", "highlights": ["string"]}],
  "education": [{"degree": "string", "institution": "string", "year": "string"}],
  "inferredPreferences": {
    "targetRoles": ["string"],
    "searchQueriesHe": ["2-4 short Hebrew search terms (1-3 words)"],
    "searchQueriesEn": ["2-4 short English search terms (1-3 words)"],
    "matchKeywords": ["12-25 bilingual Hebrew & English role/skill keywords"],
    "seniority": "string",
    "workModels": ["remote" | "hybrid" | "onsite"],
    "locations": ["string"],
    "languages": ["string"]
  },
  "clarifyingQuestions": [
    {
      "fieldKey": "salaryMinNis | workModels | locations | targetRoles | seniority | noticePeriod | blockedCompanies | dealBreakers | linkedinUrl | workAuthorization | extraNotes",
      "questionHe": "שאלה בעברית",
      "reasonHe": "למה זה חשוב",
      "inputType": "select | multiselect | text | number_range",
      "suggestedOptions": ["אפשרות 1", "אפשרות 2"]
    }
  ]
}`;

  try {
    const parsed = await callGeminiRestJson<GeminiCvResponse>(apiKey, model, prompt);
    const now = new Date().toISOString();
    const profile: CandidateProfile = {
      rawCvText,
      cvFilename: filename,
      cvLanguage: language,
      fullName: parsed.fullName || '',
      email: parsed.email || '',
      phone: parsed.phone || '',
      linkedinUrl: parsed.linkedinUrl || '',
      githubUrl: parsed.githubUrl || '',
      portfolioUrl: parsed.portfolioUrl || '',
      currentTitle: parsed.currentTitle || '',
      yearsOfExperience: parsed.yearsOfExperience ?? undefined,
      summary: parsed.summary || '',
      skills: Array.isArray(parsed.skills) ? parsed.skills : [],
      experience: Array.isArray(parsed.experience) ? parsed.experience : [],
      education: Array.isArray(parsed.education) ? parsed.education : [],
      preferences: {
        targetRoles: parsed.inferredPreferences?.targetRoles || [],
        searchQueriesHe: Array.isArray(parsed.inferredPreferences?.searchQueriesHe)
          ? parsed.inferredPreferences.searchQueriesHe.filter(Boolean)
          : [],
        searchQueriesEn: Array.isArray(parsed.inferredPreferences?.searchQueriesEn)
          ? parsed.inferredPreferences.searchQueriesEn.filter(Boolean)
          : [],
        matchKeywords: Array.isArray(parsed.inferredPreferences?.matchKeywords)
          ? parsed.inferredPreferences.matchKeywords.filter(Boolean)
          : [],
        seniority: parsed.inferredPreferences?.seniority || '',
        workModels: parsed.inferredPreferences?.workModels || [],
        locations: parsed.inferredPreferences?.locations || [],
        languages: parsed.inferredPreferences?.languages || [],
        blockedCompanies: [],
        preferredIndustries: [],
        dealBreakers: [],
      },
      updatedAt: now,
    };

    const questions: ClarifyingQuestion[] = (parsed.clarifyingQuestions || []).map((q) => ({
      id: genId(),
      fieldKey: q.fieldKey || 'extraNotes',
      questionHe: q.questionHe,
      reasonHe: q.reasonHe || '',
      inputType: q.inputType || 'text',
      suggestedOptions: Array.isArray(q.suggestedOptions) ? q.suggestedOptions : [],
      createdAt: now,
    }));

    return {
      profile,
      questions: questions.length > 0 ? questions : buildFallbackQuestions(profile),
      usedFallback: false,
    };
  } catch (err) {
    console.warn('[GeminiBrowser] parseCv fell back:', err);
    return { ...heuristicParseCv(rawCvText, filename, language), usedFallback: true };
  }
}

export function applyQuestionAnswerToProfileBrowser(
  profile: CandidateProfile,
  fieldKey: string,
  answer: string,
): CandidateProfile {
  const clean = answer.trim();
  const prefs: CandidatePreferences = { ...profile.preferences };
  const next: CandidateProfile = { ...profile, preferences: prefs };
  const list = clean
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  switch (fieldKey) {
    case 'salaryMinNis': {
      const nums = clean.match(/\d{2,6}/g)?.map((n) => {
        const v = Number(n.replace(/,/g, ''));
        return v < 100 ? v * 1000 : v;
      });
      if (nums && nums.length >= 1) {
        prefs.salaryMinNis = nums[0];
        if (nums[1]) prefs.salaryMaxNis = nums[1];
      }
      break;
    }
    case 'workModels': {
      const models = new Set<WorkModel>();
      const l = clean.toLowerCase();
      if (l.includes('היברידי') || l.includes('hybrid')) models.add('hybrid');
      if (l.includes('מרחוק') || l.includes('remote')) models.add('remote');
      if (l.includes('משרד') || l.includes('onsite') || l.includes('on-site')) models.add('onsite');
      prefs.workModels = Array.from(models);
      break;
    }
    case 'locations':
      prefs.locations = list;
      break;
    case 'targetRoles':
      prefs.targetRoles = list;
      prefs.searchQueriesHe = undefined;
      prefs.searchQueriesEn = undefined;
      prefs.matchKeywords = undefined;
      break;
    case 'seniority':
      prefs.seniority = clean;
      break;
    case 'noticePeriod':
      prefs.noticePeriod = clean;
      break;
    case 'blockedCompanies':
      if (!clean.includes('אין מגבלות')) {
        prefs.blockedCompanies = Array.from(new Set([...prefs.blockedCompanies, ...list]));
      }
      break;
    case 'preferredIndustries':
      prefs.preferredIndustries = list;
      break;
    case 'dealBreakers':
      prefs.dealBreakers = Array.from(new Set([...prefs.dealBreakers, ...list]));
      break;
    case 'linkedinUrl':
      next.linkedinUrl = clean;
      break;
    case 'githubUrl':
      next.githubUrl = clean;
      break;
    case 'phone':
      next.phone = clean;
      break;
    case 'workAuthorization':
      prefs.workAuthorization = clean;
      break;
    default:
      prefs.extraNotes = [prefs.extraNotes, `${fieldKey}: ${clean}`].filter(Boolean).join('\n');
      break;
  }
  return next;
}

export async function continueInterviewChatBrowser(
  profile: CandidateProfile,
  questions: ClarifyingQuestion[],
  history: ChatMessage[],
  userMessage: string,
  apiKey: string,
  model: string,
): Promise<{ replyHe: string; updatedProfile: CandidateProfile }> {
  if (!apiKey.trim()) {
    return {
      replyHe: 'שמרתי את ההעדפה בפרופיל. כדי להפעיל שיחת AI חכמה, הזן מפתח Gemini API בהגדרות.',
      updatedProfile: {
        ...profile,
        preferences: {
          ...profile.preferences,
          extraNotes: [profile.preferences.extraNotes, userMessage].filter(Boolean).join('\n'),
        },
      },
    };
  }

  const prompt = `אתה סוכן חיפוש עבודה חכם בעברית המראיין מועמד כדי לדייק סריקת משרות ב-24 שעות.
פרופיל: ${JSON.stringify({ ...profile, rawCvText: profile.rawCvText.slice(0, 2200) })}
שאלות: ${JSON.stringify(questions.map((q) => ({ q: q.questionHe, a: q.answer })))}
שיחה אחרונה: ${JSON.stringify(history.slice(-6))}
הודעה חדשה מהמשתמש: "${userMessage}"

החזר JSON:
{
  "replyHe": "תשובה בעברית",
  "preferencePatches": {
    "targetRoles": ["string"],
    "seniority": "string",
    "workModels": ["remote"|"hybrid"|"onsite"],
    "locations": ["string"],
    "salaryMinNis": number,
    "noticePeriod": "string",
    "blockedCompanies": ["string"],
    "dealBreakers": ["string"],
    "extraNotes": "string"
  }
}`;

  try {
    const res = await callGeminiRestJson<{
      replyHe: string;
      preferencePatches?: Partial<CandidatePreferences>;
    }>(apiKey, model, prompt);
    const p = res.preferencePatches || {};
    return {
      replyHe: res.replyHe || 'עדכנתי את ההעדפות שלך!',
      updatedProfile: {
        ...profile,
        preferences: {
          ...profile.preferences,
          ...(p.targetRoles ? { targetRoles: p.targetRoles } : {}),
          ...(p.seniority ? { seniority: p.seniority } : {}),
          ...(p.workModels ? { workModels: p.workModels } : {}),
          ...(p.locations ? { locations: p.locations } : {}),
          ...(p.salaryMinNis !== undefined ? { salaryMinNis: p.salaryMinNis } : {}),
          ...(p.noticePeriod ? { noticePeriod: p.noticePeriod } : {}),
          ...(p.blockedCompanies
            ? { blockedCompanies: Array.from(new Set([...profile.preferences.blockedCompanies, ...p.blockedCompanies])) }
            : {}),
          ...(p.dealBreakers
            ? { dealBreakers: Array.from(new Set([...profile.preferences.dealBreakers, ...p.dealBreakers])) }
            : {}),
          ...(p.extraNotes ? { extraNotes: p.extraNotes } : {}),
        },
      },
    };
  } catch {
    return {
      replyHe: 'שמרתי את ההנחיה בפרופיל.',
      updatedProfile: {
        ...profile,
        preferences: {
          ...profile.preferences,
          extraNotes: [profile.preferences.extraNotes, userMessage].filter(Boolean).join('\n'),
        },
      },
    };
  }
}

export interface RawSnapshotJobInput {
  tempId: string;
  company: string;
  title: string;
  location: string;
  description: string;
}

export interface ScoredJobOutput {
  tempId: string;
  matchScore: number;
  isRelevant: boolean;
  hebrewSummary: string;
  whyItFits: string[];
  gapsOrWatchouts: string[];
  detectedSkills: string[];
  workModel: WorkModel;
}

export function heuristicScoreJobBrowser(
  profile: CandidateProfile | null,
  job: RawSnapshotJobInput,
  errorReason?: string,
): ScoredJobOutput {
  const haystack = `${job.title} ${job.location} ${job.description}`.toLowerCase();
  const skills = profile?.skills || [];
  const matched = skills.filter((s) => haystack.includes(s.toLowerCase()));
  const roleTokens = [...(profile?.preferences.targetRoles || []), profile?.currentTitle || '']
    .join(' ')
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 2);
  const titleHits = roleTokens.filter((t) => job.title.toLowerCase().includes(t)).length;

  let score = profile ? 40 + Math.min(35, matched.length * 8) + Math.min(22, titleHits * 11) : 62;
  score = Math.max(10, Math.min(95, score));

  let workModel: WorkModel = 'unknown';
  if (haystack.includes('hybrid') || haystack.includes('היבריד')) workModel = 'hybrid';
  else if (haystack.includes('remote') || haystack.includes('מרחוק') || haystack.includes('מהבית')) workModel = 'remote';
  else if (haystack.includes('on-site') || haystack.includes('onsite') || haystack.includes('משרד')) workModel = 'onsite';

  const shortErr = errorReason ? errorReason.slice(0, 120) : '';
  const suffix = errorReason
    ? `(ניתוח בסיסי — קריאת Gemini נכשלה: ${shortErr})`
    : '(הזן מפתח Gemini בהגדרות לתקציר AI מלא)';
  const gapNotice = errorReason
    ? `שגיאת Gemini: ${shortErr} — לחץ "בדוק חיבור Gemini" בהגדרות`
    : 'נבדק במצב בסיסי ללא מפתח Gemini';

  return {
    tempId: job.tempId,
    matchScore: score,
    isRelevant: score >= 55,
    hebrewSummary: profile
      ? `משרת ${job.title} ב-${job.company} (${job.location}). זוהו ${matched.length} התאמות מיומנות מהקו"ח. ${suffix}.`
      : `משרת ${job.title} ב-${job.company} (${job.location}) — פורסמה לאחרונה. העלה קו"ח לדירוג מדויק.`,
    whyItFits: matched.length > 0 ? [`התאמה: ${matched.slice(0, 4).join(', ')}`] : ['משרה טרייה מה-24 שעות האחרונות'],
    gapsOrWatchouts: profile ? [gapNotice] : ['טרם הועלו קורות חיים'],
    detectedSkills: matched,
    workModel,
  };
}

export async function scoreAndSummarizeJobsBrowser(
  profile: CandidateProfile | null,
  jobs: RawSnapshotJobInput[],
  apiKey: string,
  model: string,
): Promise<ScoredJobOutput[]> {
  if (jobs.length === 0) return [];
  if (!profile || !apiKey.trim()) {
    return jobs.map((j) => heuristicScoreJobBrowser(profile, j));
  }

  const prompt = `אתה מסנן משרות עבור מועמד בישראל על בסיס קורות החיים והעדפותיו המלאות.
פרופיל: ${JSON.stringify({
    currentTitle: profile.currentTitle,
    yearsOfExperience: profile.yearsOfExperience,
    skills: profile.skills,
    summary: profile.summary,
    preferences: profile.preferences,
    rawSnippet: profile.rawCvText.slice(0, 2600),
  })}

המשרות:
${JSON.stringify(
  jobs.map((j) => ({
    tempId: j.tempId,
    company: j.company,
    title: j.title,
    location: j.location,
    description: j.description.slice(0, 1800),
  })),
)}

החזר JSON:
{
  "results": [
    {
      "tempId": "string",
      "matchScore": number,
      "isRelevant": boolean,
      "hebrewSummary": "תקציר קצר וברור בעברית (2-3 משפטים)",
      "whyItFits": ["סיבה 1", "סיבה 2"],
      "gapsOrWatchouts": ["פער לבדיקה"],
      "detectedSkills": ["Skill"],
      "workModel": "remote" | "hybrid" | "onsite" | "unknown"
    }
  ]
}`;

  try {
    const parsed = await callGeminiRestJson<unknown>(apiKey, model, prompt);
    const rawItems: Array<Partial<ScoredJobOutput>> = Array.isArray(parsed)
      ? (parsed as Array<Partial<ScoredJobOutput>>)
      : Array.isArray((parsed as { results?: unknown })?.results)
        ? ((parsed as { results: Array<Partial<ScoredJobOutput>> }).results)
        : Array.isArray((parsed as { jobs?: unknown })?.jobs)
          ? ((parsed as { jobs: Array<Partial<ScoredJobOutput>> }).jobs)
          : [];

    const map = new Map<string, Partial<ScoredJobOutput>>();
    rawItems.forEach((r, idx) => {
      map.set(String(r.tempId ?? idx), r);
    });

    return jobs.map((j, idx) => {
      const r = map.get(j.tempId) || (rawItems.length === jobs.length ? rawItems[idx] : undefined);
      if (!r || !r.hebrewSummary) {
        return heuristicScoreJobBrowser(profile, j, 'תגובת Gemini חסרה תקציר');
      }
      const score = Math.max(0, Math.min(100, Number(r.matchScore ?? 60)));
      const wm = r.workModel && ['remote', 'hybrid', 'onsite', 'unknown'].includes(r.workModel) ? r.workModel : 'unknown';
      return {
        tempId: j.tempId,
        matchScore: score,
        isRelevant: typeof r.isRelevant === 'boolean' ? r.isRelevant : score >= 55,
        hebrewSummary: String(r.hebrewSummary),
        whyItFits: Array.isArray(r.whyItFits) ? r.whyItFits.map(String) : [],
        gapsOrWatchouts: Array.isArray(r.gapsOrWatchouts) ? r.gapsOrWatchouts.map(String) : [],
        detectedSkills: Array.isArray(r.detectedSkills) ? r.detectedSkills.map(String) : [],
        workModel: wm,
      };
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn('[GeminiBrowser] scoreBatch fell back:', reason);
    return jobs.map((j) => heuristicScoreJobBrowser(profile, j, reason));
  }
}

function esc(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildPrintableCvHtml(
  profile: CandidateProfile,
  data: {
    headline: string;
    summary: string;
    highlightedSkills: string[];
    experience: Array<{ role: string; company: string; period: string; highlights: string[] }>;
    education: Array<{ degree: string; institution: string; year: string }>;
  },
  lang: 'he' | 'en',
): string {
  const isHe = lang === 'he';
  const contact = [profile.email, profile.phone, profile.preferences.locations?.[0], profile.linkedinUrl, profile.githubUrl]
    .filter(Boolean)
    .map((c) => `<span>${esc(c || '')}</span>`)
    .join(' • ');

  return `<!DOCTYPE html>
<html lang="${isHe ? 'he' : 'en'}" dir="${isHe ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8" />
<title>${esc(profile.fullName || 'CV')} - Tailored CV</title>
<style>
  @page { size: A4; margin: 14mm; }
  body { font-family: 'Heebo', Arial, sans-serif; color: #111827; max-width: 820px; margin: 0 auto; padding: 20px; line-height: 1.5; }
  .toolbar { background: #0f766e; color: #fff; padding: 10px 16px; border-radius: 8px; margin-bottom: 18px; display: flex; justify-content: space-between; align-items: center; }
  .toolbar button { background: #fff; color: #0f766e; border: 0; padding: 8px 14px; border-radius: 6px; font-weight: 700; cursor: pointer; }
  @media print { .toolbar { display: none; } body { padding: 0; } }
  header { border-bottom: 2px solid #0f766e; padding-bottom: 10px; margin-bottom: 14px; }
  h1 { margin: 0 0 4px 0; font-size: 21pt; }
  h2 { font-size: 11.5pt; color: #0f766e; border-bottom: 1px solid #e2e8f0; padding-bottom: 3px; }
  .skills { display: flex; flex-wrap: wrap; gap: 6px; }
  .pill { background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 4px; padding: 2px 8px; font-size: 9.5pt; }
</style>
</head>
<body>
  <div class="toolbar">
    <span>קורות חיים מותאמים למשרה — מוכן לשמירה כ-PDF</span>
    <button onclick="window.print()">הדפס / שמור כ-PDF</button>
  </div>
  <header>
    <h1>${esc(profile.fullName)}</h1>
    <div style="color:#0f766e;font-weight:700;margin-bottom:4px;">${esc(data.headline || profile.currentTitle)}</div>
    <div style="color:#475569;font-size:9.5pt;">${contact}</div>
  </header>
  ${data.summary ? `<section><h2>${isHe ? 'תמצית מקצועית' : 'Summary'}</h2><p>${esc(data.summary)}</p></section>` : ''}
  ${data.highlightedSkills.length ? `<section><h2>${isHe ? 'מיומנויות מרכזיות' : 'Skills'}</h2><div class="skills">${data.highlightedSkills.map((s) => `<span class="pill">${esc(s)}</span>`).join('')}</div></section>` : ''}
  ${data.experience.length ? `<section><h2>${isHe ? 'ניסיון תעסוקתי' : 'Experience'}</h2>${data.experience.map((e) => `<div><strong>${esc(e.role)} — ${esc(e.company)}</strong> <span style="color:#475569">${esc(e.period)}</span><ul>${e.highlights.map((h) => `<li>${esc(h)}</li>`).join('')}</ul></div>`).join('')}</section>` : ''}
  ${data.education.length ? `<section><h2>${isHe ? 'השכלה' : 'Education'}</h2>${data.education.map((ed) => `<div><strong>${esc(ed.degree)}</strong> — ${esc(ed.institution)} (${esc(ed.year)})</div>`).join('')}</section>` : ''}
</body>
</html>`;
}

export async function generateTailoredPackBrowser(
  profile: CandidateProfile,
  job: JobPosting,
  apiKey: string,
  model: string,
): Promise<ApplicationPack> {
  const lang = detectLanguageBrowser(job.description || job.title);
  let tailored = {
    headline: profile.currentTitle || job.title,
    summary: profile.summary,
    highlightedSkills: profile.skills,
    experience: profile.experience,
    education: profile.education,
  };
  let coverLetter =
    lang === 'he'
      ? `שלום רב,\n\nאשמח להגיש מועמדות למשרת ${job.title} ב-${job.company}. הניסיון שלי ב-${profile.skills.slice(0, 5).join(', ')} מתאים מאוד לדרישות התפקיד.\n\nבברכה,\n${profile.fullName}`
      : `Dear ${job.company} Team,\n\nI am excited to apply for the ${job.title} role. With hands-on experience in ${profile.skills.slice(0, 5).join(', ')}, I look forward to contributing to your team.\n\nBest regards,\n${profile.fullName}`;

  let screeningAnswers: ScreeningAnswer[] = [
    {
      question: lang === 'he' ? 'זמינות / הודעה מוקדמת' : 'Notice period',
      answer: profile.preferences.noticePeriod || 'Flexible',
    },
    {
      question: lang === 'he' ? 'ציפיות שכר' : 'Salary expectations',
      answer: profile.preferences.salaryMinNis ? `${profile.preferences.salaryMinNis.toLocaleString()} NIS` : 'Open to discuss',
    },
  ];

  if (apiKey.trim()) {
    const prompt = `התאם את קורות החיים למשרה הזו (בלי להמציא ניסיון שלא קיים!), כתוב מכתב מקדים קצר וענה על שאלות סינון נפוצות בשפת המשרה (${lang === 'he' ? 'עברית' : 'אנגלית'}).
פרופיל: ${JSON.stringify({ ...profile, rawCvText: profile.rawCvText.slice(0, 5000) })}
משרה: ${job.title} ב-${job.company} (${job.location})
תיאור: ${job.description.slice(0, 3500)}

החזר JSON:
{
  "tailoredCv": {
    "headline": "string",
    "summary": "string",
    "highlightedSkills": ["string"],
    "experience": [{"role": "string", "company": "string", "period": "string", "highlights": ["string"]}],
    "education": [{"degree": "string", "institution": "string", "year": "string"}]
  },
  "coverLetter": "string",
  "screeningAnswers": [{"question": "string", "answer": "string"}]
}`;
    try {
      const res = await callGeminiRestJson<{
        tailoredCv?: typeof tailored;
        coverLetter?: string;
        screeningAnswers?: ScreeningAnswer[];
      }>(apiKey, model, prompt);
      if (res.tailoredCv) tailored = { ...tailored, ...res.tailoredCv };
      if (res.coverLetter) coverLetter = res.coverLetter;
      if (Array.isArray(res.screeningAnswers) && res.screeningAnswers.length > 0) {
        screeningAnswers = res.screeningAnswers;
      }
    } catch (err) {
      console.warn('[GeminiBrowser] tailor fallback:', err);
    }
  }

  return {
    id: genId(),
    jobId: job.id,
    tailoredCvHtml: buildPrintableCvHtml(profile, tailored, lang),
    coverLetter,
    coverLetterLang: lang,
    screeningAnswers,
    methodUsed: 'serverless-browser',
    createdAt: new Date().toISOString(),
  };
}
