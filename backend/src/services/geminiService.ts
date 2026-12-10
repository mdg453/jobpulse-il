import { GoogleGenAI } from '@google/genai';
import { v4 as uuidv4 } from 'uuid';
import { getEffectiveGeminiApiKey, getProfile, getSettings, listJobs, saveProfile, upsertJob } from '../db/database.js';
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
} from '../../../shared/types.js';
import { paths } from '../config.js';
import { generateTailoredCvPdf, renderTailoredCvHtml, type TailoredCvData } from './cvPdfGenerator.js';
import { detectLanguage } from './cvParser.js';
import { sseBus } from './sseBus.js';

let lastGeminiError: string | null = null;

export function getLastGeminiError(): string | null {
  return lastGeminiError;
}

function getClientModes(apiKey: string): Array<{ ai: GoogleGenAI; mode: 'vertex_express' | 'ai_studio' }> {
  const trimmed = apiKey.trim();
  if (trimmed.startsWith('AQ.')) {
    return [
      { ai: new GoogleGenAI({ apiKey: trimmed, vertexai: true }), mode: 'vertex_express' },
      { ai: new GoogleGenAI({ apiKey: trimmed }), mode: 'ai_studio' },
    ];
  }
  return [
    { ai: new GoogleGenAI({ apiKey: trimmed }), mode: 'ai_studio' },
    { ai: new GoogleGenAI({ apiKey: trimmed, vertexai: true }), mode: 'vertex_express' },
  ];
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

const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';

function getModelCandidates(preferred?: string): string[] {
  const p = (preferred || DEFAULT_GEMINI_MODEL).trim();
  return Array.from(new Set([p, 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.5-flash-lite']));
}

function isTransientError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return msg.includes('503') || msg.includes('429') || msg.includes('high demand') || msg.includes('unavailable');
}

function isEndpointOrAuthError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return msg.includes('400') || msg.includes('401') || msg.includes('403') || msg.includes('404') || msg.includes('not_found');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function listAvailableGeminiModels(overrideKey?: string): Promise<GeminiModelOption[]> {
  const apiKey = (overrideKey ?? getEffectiveGeminiApiKey()).trim();
  const map = new Map<string, GeminiModelOption>(GEMINI_MODEL_OPTIONS.map((m) => [m.id, m]));
  if (!apiKey) return Array.from(map.values());

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
      { signal: AbortSignal.timeout(7000) },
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

async function callGeminiJson<T>(prompt: string): Promise<T> {
  const apiKey = getEffectiveGeminiApiKey();
  if (!apiKey) {
    throw new Error('MISSING_GEMINI_KEY');
  }
  const settings = getSettings();
  const models = getModelCandidates(settings.geminiModel);
  const attempts = getClientModes(apiKey);
  let lastErr: unknown;

  for (const model of models) {
    for (const attempt of attempts) {
      for (let retry = 0; retry < 2; retry++) {
        try {
          const response = await attempt.ai.models.generateContent({
            model,
            contents: prompt,
            config: {
              responseMimeType: 'application/json',
              temperature: 0.25,
            },
          });
          const text = response.text || '';
          const cleaned = extractJsonString(text);
          lastGeminiError = null;
          return JSON.parse(cleaned) as T;
        } catch (err) {
          lastErr = err;
          if (isTransientError(err) && retry === 0) {
            await sleep(1200);
            continue;
          }
          break;
        }
      }
      if (!isEndpointOrAuthError(lastErr)) {
        break;
      }
    }
  }

  lastGeminiError = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw lastErr;
}

const CV_OCR_PROMPT = `חלץ את כל הטקסט מתוך קובץ קורות החיים המצורף (PDF סרוק/תמונה או עיצוב Canva), במדויק מילה במילה בעברית ובאנגלית כפי שהוא מופיע במסמך.
שמור על הפרדת עמודות ושורות ברורה (שם מלא, פרטי קשר, תקציר, השכלה, ניסיון, מיומנויות, התנדבות, שפות).
אל תמציא פרטים ואל תדלג על מספרים, אימייל או טלפון. החזר אך ורק את הטקסט המחולץ כטקסט נקי (ללא עטיפת markdown).`;

export async function ocrCvWithGemini(buffer: Buffer, mimeType: string): Promise<string> {
  const apiKey = getEffectiveGeminiApiKey();
  if (!apiKey) {
    throw new Error(
      'קובץ קורות החיים הוא PDF סרוק / תמונה (למשל מ-Canva) ללא שכבת טקסט. כדי לקרוא אותו אוטומטית (OCR), הזן מפתח Google Gemini API חינמי במסך ההגדרות — או העלה PDF טקסטואלי / DOCX.',
    );
  }

  const settings = getSettings();
  const models = getModelCandidates(settings.geminiModel);
  const attempts = getClientModes(apiKey);
  const base64Data = buffer.toString('base64');
  let lastErr: unknown;

  for (const model of models) {
    for (const attempt of attempts) {
      for (let retry = 0; retry < 2; retry++) {
        try {
          const response = await attempt.ai.models.generateContent({
            model,
            contents: [
              {
                role: 'user',
                parts: [
                  { inlineData: { mimeType, data: base64Data } },
                  { text: CV_OCR_PROMPT },
                ],
              },
            ],
            config: { temperature: 0.1 },
          });
          const text = (response.text || '').trim();
          if (text) {
            lastGeminiError = null;
            return text;
          }
        } catch (err) {
          lastErr = err;
          if (isTransientError(err) && retry === 0) {
            await sleep(1200);
            continue;
          }
          break;
        }
      }
      if (!isEndpointOrAuthError(lastErr)) {
        break;
      }
    }
  }

  lastGeminiError = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw lastErr instanceof Error ? lastErr : new Error('שגיאה בקריאת קובץ קורות החיים הסרוק באמצעות Gemini OCR');
}

export async function testGeminiConnection(
  overrideKey?: string,
  overrideModel?: string,
): Promise<{ ok: boolean; mode?: 'vertex_express' | 'ai_studio'; model: string; error?: string }> {
  const apiKey = (overrideKey ?? getEffectiveGeminiApiKey()).trim();
  const models = getModelCandidates(overrideModel ?? getSettings().geminiModel);
  if (!apiKey) {
    return { ok: false, model: models[0], error: 'לא הוזן מפתח Gemini API.' };
  }

  const attempts = getClientModes(apiKey);
  let lastErr = '';
  for (const model of models) {
    for (const attempt of attempts) {
      try {
        const res = await attempt.ai.models.generateContent({
          model,
          contents: 'Reply with JSON: {"ok": true}',
          config: { responseMimeType: 'application/json', temperature: 0 },
        });
        if (res.text) {
          lastGeminiError = null;
          return { ok: true, mode: attempt.mode, model };
        }
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }
  }
  lastGeminiError = lastErr;
  return { ok: false, model: models[0], error: lastErr || 'חיבור ל-Gemini נכשל.' };
}

function buildFallbackQuestions(profile: CandidateProfile): ClarifyingQuestion[] {
  const now = new Date().toISOString();
  const qs: ClarifyingQuestion[] = [];
  if (!profile.preferences.salaryMinNis) {
    qs.push({
      id: uuidv4(),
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
      id: uuidv4(),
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
      id: uuidv4(),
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
      id: uuidv4(),
      fieldKey: 'noticePeriod',
      questionHe: 'מהי זמינותך לתחילת עבודה / תקופת הודעה מוקדמת?',
      reasonHe: 'רוב מערכות הגיוס (Greenhouse, Comeet, Lever) שואלות זאת כשאלת חובה.',
      inputType: 'select',
      suggestedOptions: ['מיידית', 'שבועיים', 'חודש', 'חודשיים+'],
      createdAt: now,
    });
  }
  if (!profile.preferences.seniority) {
    qs.push({
      id: uuidv4(),
      fieldKey: 'seniority',
      questionHe: 'מהי רמת הבכירות (Seniority) של המשרות שתרצה/י שנאתר?',
      reasonHe: 'לדיוק ההתאמה בין Junior, Mid, Senior, Team Lead או Management.',
      inputType: 'select',
      suggestedOptions: ['Junior / Entry', 'Mid-Level', 'Senior', 'Tech Lead / Staff', 'Team Lead / Manager'],
      createdAt: now,
    });
  }
  qs.push({
    id: uuidv4(),
    fieldKey: 'blockedCompanies',
    questionHe: 'האם יש חברות או תחומים שתרצה/י שנחסום לחלוטין (למשל מקום העבודה הנוכחי או הימורים/קריפטו)?',
    reasonHe: 'כדי למנוע הגשה בטעות למקום הנוכחי או לחברות שאינן רלוונטיות.',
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
  const phoneMatch = rawCvText.match(/(?:\+972|0)[-\s]?5\d[-\s]?\d{3}[-\s]?\d{4}/);
  const linkedinMatch = rawCvText.match(/https?:\/\/(?:www\.)?linkedin\.com\/in\/[^\s)]+/i);
  const githubMatch = rawCvText.match(/https?:\/\/(?:www\.)?github\.com\/[^\s)]+/i);

  const commonTech = [
    'TypeScript', 'JavaScript', 'React', 'Node.js', 'Python', 'Java', 'Go', 'C#', 'C++',
    'AWS', 'GCP', 'Azure', 'Kubernetes', 'Docker', 'PostgreSQL', 'MongoDB', 'Redis',
    'SQL', 'GraphQL', 'Next.js', 'FastAPI', 'Django', 'Spring', 'Terraform', 'CI/CD',
    'Machine Learning', 'LLM', 'Product Management', 'QA', 'Playwright', 'Cybersecurity',
  ];
  const lowerText = rawCvText.toLowerCase();
  const detectedSkills = commonTech.filter((s) => lowerText.includes(s.toLowerCase()));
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
    currentTitle: detectedSkills.length > 0 ? `${detectedSkills.slice(0, 2).join(' / ')} Specialist` : candidateTitleLine || '',
    skills: detectedSkills,
    summary: rawCvText.slice(0, 420),
    experience: [],
    education: [],
    preferences: {
      targetRoles: candidateTitleLine ? [candidateTitleLine] : [],
      searchQueriesHe: [],
      searchQueriesEn: [],
      matchKeywords: [...detectedSkills, ...(candidateTitleLine ? [candidateTitleLine] : [])],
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

  return {
    profile,
    questions: buildFallbackQuestions(profile),
  };
}

export async function parseCvAndFindGaps(
  rawCvText: string,
  filename: string,
  language: 'he' | 'en',
): Promise<{ profile: CandidateProfile; questions: ClarifyingQuestion[]; usedFallback: boolean }> {
  if (!getEffectiveGeminiApiKey()) {
    const fallback = heuristicParseCv(rawCvText, filename, language);
    return { ...fallback, usedFallback: true };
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
קיבלת את הטקסט הגולמי של קורות חיים של מועמד/ת.

משימה 1: חלץ את כל הפרטים הקיימים במדויק מתוך קורות החיים (אל תמציא פרטים שלא כתובים!).
משימה 2: הפק מונחי חיפוש מדויקים ללוחות דרושים בישראל ובעולם (גם בעברית וגם באנגלית) כדי שנוכל לחפש ולסנן משרות עבור המועמד/ת ללא תלות בשפת קורות החיים:
  - searchQueriesHe: 4-6 ביטויי חיפוש קצרים בעברית (1-3 מילים כל אחד) המשלבים התמחות מדויקת וגם מונחים רחבים נפוצים בישראל (כגון "פסיכולוגיה תעסוקתית", "פסיכולוג", "מיון והערכה", "משאבי אנוש", "רכזת גיוס" — לעולם לא משפטים ארוכים).
  - searchQueriesEn: 4-6 ביטויי חיפוש קצרים באנגלית (1-3 מילים כל אחד, כגון "Organizational Psychology", "Talent Assessment", "HR Specialist", "Recruiter", "People Operations").
  - matchKeywords: 15-25 מילות מפתח מקצועיות דו-לשוניות (בעברית ובאנגלית) של תפקידים קרובים, מיומנויות ומילים נרדפות, כדי שמנוע ההתאמה יזהה משרות רלוונטיות גם כשלוח המשרות כתוב באנגלית וקורות החיים בעברית (ולהפך).
משימה 3: בדוק מה חסר או לא ברור בקורות החיים כדי שנוכל:
  א) להחליט במדויק אילו משרות מה-24 שעות האחרונות רלוונטיות (למשל: ציפיות שכר ברוטו בש"ח, העדפת היברידי/מרחוק/משרד, אזורים מועדפים בארץ, תפקידי יעד מדויקים אם יש כמה כיוונים, רמת בכירות, תעשיות/חברות לחסימה כולל חברה נוכחית, תנאי סף/deal breakers).
  ב) למלא אוטומטית טפסי הגשה ב-ATS (כגון: זמינות/הודעה מוקדמת, קישור LinkedIn/Portfolio אם חסר ורלוונטי, אישור עבודה/דרכון, שפות).

הנחיה קריטית: שאל אך ורק על דברים שלא מופיעים בצורה ברורה בקורות החיים! אם נתון כבר כתוב במפורש (למשל טלפון, LinkedIn או עיר מגורים אם כתובה), אל תשאל עליו. נסח בין 5 ל-8 שאלות ממוקדות, נעימות וברורות בעברית עם הצעות תשובה מהירות (suggestedOptions).

טקסט קורות החיים:
"""
${rawCvText.slice(0, 18000)}
"""

החזר JSON תקין בדיוק במבנה הבא:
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
      "reasonHe": "למה זה חשוב להתאמת המשרות או להגשה",
      "inputType": "select | multiselect | text | number_range",
      "suggestedOptions": ["אפשרות 1", "אפשרות 2"]
    }
  ]
}`;

  try {
    const parsed = await callGeminiJson<GeminiCvResponse>(prompt);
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
      id: uuidv4(),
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
    console.warn('[Gemini] parseCvAndFindGaps fell back:', err);
    const fallback = heuristicParseCv(rawCvText, filename, language);
    return { ...fallback, usedFallback: true };
  }
}

export function applyQuestionAnswerToProfile(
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
        const val = Number(n.replace(/,/g, ''));
        return val < 100 ? val * 1000 : val;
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

export async function continueInterviewChat(
  profile: CandidateProfile,
  questions: ClarifyingQuestion[],
  history: ChatMessage[],
  userMessage: string,
): Promise<{ replyHe: string; updatedProfile: CandidateProfile }> {
  if (!getEffectiveGeminiApiKey()) {
    const updated: CandidateProfile = {
      ...profile,
      preferences: {
        ...profile.preferences,
        extraNotes: [profile.preferences.extraNotes, userMessage].filter(Boolean).join('\n'),
      },
    };
    return {
      replyHe:
        'שמרתי את ההעדפה שלך בפרופיל. כדי שאוכל לנהל שיחת אפיון חכמה ולחדד קריטריונים אוטומטית, כדאי להזין מפתח Gemini API במסך ההגדרות.',
      updatedProfile: updated,
    };
  }

  interface ChatResponse {
    replyHe: string;
    preferencePatches: Partial<CandidatePreferences>;
  }

  const prompt = `אתה סוכן חיפוש עבודה חכם בעברית המראיין מועמד כדי לדייק את קריטריוני הסריקה של משרות ב-24 השעות האחרונות.
פרופיל נוכחי:
${JSON.stringify({ ...profile, rawCvText: profile.rawCvText.slice(0, 2500) })}

שאלות אפיון פתוחות/נענו:
${JSON.stringify(questions.map((q) => ({ q: q.questionHe, a: q.answer })))}

היסטוריית שיחה אחרונה:
${JSON.stringify(history.slice(-8))}

הודעת המשתמש החדשה:
"${userMessage}"

עדכן אם יש שינויים בהעדפות (למשל תפקידים, חברות חסומות, שכר, אזור, dealBreakers, extraNotes), וענה תשובה תמציתית, טבעית וידידותית בעברית. אם חסר פרט קריטי נוסף שיועיל לסינון משרות — שאל שאלת המשך קצרה אחת.

החזר JSON בדיוק במבנה:
{
  "replyHe": "string",
  "preferencePatches": {
    "targetRoles": ["string"] (optional),
    "seniority": "string" (optional),
    "workModels": ["remote"|"hybrid"|"onsite"] (optional),
    "locations": ["string"] (optional),
    "salaryMinNis": number (optional),
    "noticePeriod": "string" (optional),
    "blockedCompanies": ["string"] (optional),
    "preferredIndustries": ["string"] (optional),
    "dealBreakers": ["string"] (optional),
    "extraNotes": "string" (optional)
  }
}`;

  try {
    const res = await callGeminiJson<ChatResponse>(prompt);
    const p = res.preferencePatches || {};
    const merged: CandidateProfile = {
      ...profile,
      preferences: {
        ...profile.preferences,
        ...(p.targetRoles
          ? {
              targetRoles: p.targetRoles,
              searchQueriesHe: undefined,
              searchQueriesEn: undefined,
              matchKeywords: undefined,
            }
          : {}),
        ...(p.seniority ? { seniority: p.seniority } : {}),
        ...(p.workModels ? { workModels: p.workModels } : {}),
        ...(p.locations ? { locations: p.locations } : {}),
        ...(p.salaryMinNis !== undefined ? { salaryMinNis: p.salaryMinNis } : {}),
        ...(p.noticePeriod ? { noticePeriod: p.noticePeriod } : {}),
        ...(p.blockedCompanies
          ? { blockedCompanies: Array.from(new Set([...profile.preferences.blockedCompanies, ...p.blockedCompanies])) }
          : {}),
        ...(p.preferredIndustries
          ? {
              preferredIndustries: p.preferredIndustries,
              searchQueriesHe: undefined,
              searchQueriesEn: undefined,
              matchKeywords: undefined,
            }
          : {}),
        ...(p.dealBreakers
          ? { dealBreakers: Array.from(new Set([...profile.preferences.dealBreakers, ...p.dealBreakers])) }
          : {}),
        ...(p.extraNotes
          ? {
              extraNotes: p.extraNotes,
              searchQueriesHe: undefined,
              searchQueriesEn: undefined,
              matchKeywords: undefined,
            }
          : {}),
      },
    };
    return {
      replyHe: res.replyHe || 'הבנתי, עדכנתי את פרופיל ההעדפות שלך!',
      updatedProfile: merged,
    };
  } catch {
    const updated: CandidateProfile = {
      ...profile,
      preferences: {
        ...profile.preferences,
        extraNotes: [profile.preferences.extraNotes, userMessage].filter(Boolean).join('\n'),
      },
    };
    return {
      replyHe: 'שמרתי את ההערה שלך בפרופיל ונתחשב בה בסריקה הבאה.',
      updatedProfile: updated,
    };
  }
}

export interface JobCandidateInput {
  tempId: string;
  company: string;
  title: string;
  location: string;
  description: string;
}

export interface ScoredJobResult {
  tempId: string;
  matchScore: number;
  isRelevant: boolean;
  aiScored: boolean;
  hebrewSummary: string;
  whyItFits: string[];
  gapsOrWatchouts: string[];
  detectedSkills: string[];
  workModel: WorkModel;
}

export function heuristicScoreJob(
  profile: CandidateProfile,
  job: JobCandidateInput,
  errorReason?: string,
): ScoredJobResult {
  const haystack = `${job.title} ${job.location} ${job.description}`.toLowerCase();
  const skills = profile.skills.length > 0 ? profile.skills : [];
  const matchedSkills = skills.filter((s) => haystack.includes(s.toLowerCase()));
  const roleTokens = [...profile.preferences.targetRoles, profile.currentTitle]
    .join(' ')
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 2);
  const titleHits = roleTokens.filter((t) => job.title.toLowerCase().includes(t)).length;

  let score = 38;
  score += Math.min(35, matchedSkills.length * 8);
  score += Math.min(25, titleHits * 12);
  score = Math.max(10, Math.min(95, score));

  let workModel: WorkModel = 'unknown';
  if (haystack.includes('hybrid') || haystack.includes('היבריד')) workModel = 'hybrid';
  else if (haystack.includes('remote') || haystack.includes('מרחוק') || haystack.includes('מהבית')) workModel = 'remote';
  else if (haystack.includes('on-site') || haystack.includes('onsite') || haystack.includes('משרד')) workModel = 'onsite';

  const hasKey = Boolean(getEffectiveGeminiApiKey());
  const shortErr = errorReason ? errorReason.slice(0, 120) : '';
  const summarySuffix = errorReason
    ? `(ניתוח בסיסי — קריאת Gemini נכשלה: ${shortErr})`
    : hasKey
      ? '(ניתוח בסיסי — לחץ "נתח מחדש עם AI" לעדכון עם המפתח השמור)'
      : '(תקציר בסיסי — חבר מפתח Gemini API לתקציר AI מלא)';
  const gapNotice = errorReason
    ? `שגיאת Gemini: ${shortErr} — לחץ "בדוק חיבור Gemini" בהגדרות`
    : hasKey
      ? 'לחץ "נתח מחדש עם AI" כדי להחיל את מפתח ה-Gemini השמור על משרה זו'
      : 'מומלץ להזין מפתח Gemini API לניתוח פערים עמוק';

  return {
    tempId: job.tempId,
    matchScore: score,
    isRelevant: score >= 55,
    aiScored: false,
    hebrewSummary: `משרת ${job.title} בחברת ${job.company} (${job.location}). זוהו ${matchedSkills.length} מיומנויות תואמות מקורות החיים שלך. ${summarySuffix}.`,
    whyItFits:
      matchedSkills.length > 0
        ? [`התאמה בטכנולוגיות: ${matchedSkills.slice(0, 4).join(', ')}`]
        : ['התאמה כללית לכותרת התפקיד'],
    gapsOrWatchouts: [gapNotice],
    detectedSkills: matchedSkills,
    workModel,
  };
}

export async function scoreAndSummarizeJobsBatch(
  profile: CandidateProfile,
  jobs: JobCandidateInput[],
): Promise<ScoredJobResult[]> {
  if (jobs.length === 0) return [];
  if (!getEffectiveGeminiApiKey()) {
    return jobs.map((j) => heuristicScoreJob(profile, j));
  }

  const prompt = `אתה סוכן AI מומחה לגיוס והתאמת משרות בישראל (שלב 2: השוואה מעמיקה של קורות החיים מול תיאור המשרה).
השווה את הניסיון, ההשכלה, המיומנויות וההעדפות מתוך קורות החיים המלאים מול כל תיאור משרה וקבע ציון התאמה אמיתי.

פרופיל המועמד, קורות החיים והעדפותיו:
${JSON.stringify({
  currentTitle: profile.currentTitle,
  yearsOfExperience: profile.yearsOfExperience,
  skills: profile.skills,
  experience: profile.experience,
  education: profile.education,
  summary: profile.summary,
  preferences: profile.preferences,
  rawSnippet: profile.rawCvText.slice(0, 4500),
})}

המשרות לבדיקה:
${JSON.stringify(
  jobs.map((j) => ({
    tempId: j.tempId,
    company: j.company,
    title: j.title,
    location: j.location,
    description: j.description.slice(0, 2600),
  })),
)}

לכל משרה החזר:
- matchScore: ציון התאמה 0-100 לפי המדרג הבא:
  * 80-100: התאמה ישירה ומדויקת למקצוע הראשי של המועמד/ת ולתפקידי היעד.
  * 55-79: משרה משיקה חזקה באותו עולם תוכן (למשל משאבי אנוש / גיוס / HR / Talent Acquisition / מרכזי הערכה עבור פסיכולוגיה תעסוקתית, או תפקיד דומה שבו המיומנויות וההשכלה של המועמד/ת רלוונטיות).
  * 35-54: התאמה חלקית (תחום קרוב אך פער בוותק או דגש אחר).
  * 0-34: תחום שונה לחלוטין (למשל פיתוח תוכנה/סייבר למועמד/ת מ-HR/פסיכולוגיה), או הפרה של blockedCompanies / dealBreaker (<= 20 ו-isRelevant=false).
- isRelevant: boolean (true החל מהתאמה חלקית-טובה בתחום)
- hebrewSummary: תקציר קצר, חד וברור בעברית (2-3 משפטים: מה עושים בתפקיד, סביבה טכנולוגית, דגשים חשובים)
- whyItFits: מערך של 2-3 נקודות קצרות בעברית למה המשרה מתאימה למועמד
- gapsOrWatchouts: מערך של 1-3 נקודות כנות בעברית על פערים/דרישות שחסרות בקו"ח או דברים שכדאי לשים לב אליהם
- detectedSkills: טכנולוגיות/מיומנויות מרכזיות מהמשרה
- workModel: "remote" | "hybrid" | "onsite" | "unknown"

החזר JSON במבנה:
{
  "results": [
    {
      "tempId": "string",
      "matchScore": number,
      "isRelevant": boolean,
      "hebrewSummary": "string",
      "whyItFits": ["string"],
      "gapsOrWatchouts": ["string"],
      "detectedSkills": ["string"],
      "workModel": "remote" | "hybrid" | "onsite" | "unknown"
    }
  ]
}`;

  try {
    const parsed = await callGeminiJson<unknown>(prompt);
    const rawItems: Array<Partial<ScoredJobResult>> = Array.isArray(parsed)
      ? (parsed as Array<Partial<ScoredJobResult>>)
      : Array.isArray((parsed as { results?: unknown })?.results)
        ? ((parsed as { results: Array<Partial<ScoredJobResult>> }).results)
        : Array.isArray((parsed as { jobs?: unknown })?.jobs)
          ? ((parsed as { jobs: Array<Partial<ScoredJobResult>> }).jobs)
          : [];

    const map = new Map<string, Partial<ScoredJobResult>>();
    rawItems.forEach((r, idx) => {
      map.set(String(r.tempId ?? idx), r);
    });

    return jobs.map((j, idx) => {
      const r = map.get(j.tempId) || (rawItems.length === jobs.length ? rawItems[idx] : undefined);
      if (!r || !r.hebrewSummary) {
        return heuristicScoreJob(profile, j, 'תגובת Gemini חסרה תקציר');
      }
      const score = Math.max(0, Math.min(100, Number(r.matchScore ?? 60)));
      const wm = r.workModel && ['remote', 'hybrid', 'onsite', 'unknown'].includes(r.workModel) ? r.workModel : 'unknown';
      return {
        tempId: j.tempId,
        matchScore: score,
        isRelevant: typeof r.isRelevant === 'boolean' ? r.isRelevant : score >= 55,
        aiScored: true,
        hebrewSummary: String(r.hebrewSummary),
        whyItFits: Array.isArray(r.whyItFits) ? r.whyItFits.map(String) : [],
        gapsOrWatchouts: Array.isArray(r.gapsOrWatchouts) ? r.gapsOrWatchouts.map(String) : [],
        detectedSkills: Array.isArray(r.detectedSkills) ? r.detectedSkills.map(String) : [],
        workModel: wm,
      };
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn('[Gemini] scoreAndSummarizeJobsBatch fell back:', reason);
    return jobs.map((j) => heuristicScoreJob(profile, j, reason));
  }
}

export async function rescoreExistingJobs(
  hours = 48,
  forceAll = false,
): Promise<{ rescored: number; skippedAlreadyScored: number; usedGemini: boolean; error?: string }> {
  const profile = getProfile();
  if (!profile) {
    return { rescored: 0, skippedAlreadyScored: 0, usedGemini: false, error: 'טרם הועלו קורות חיים.' };
  }
  const allJobs = listJobs({ hours });
  const jobs = forceAll ? allJobs : allJobs.filter((j) => !j.aiScored);
  const skippedAlreadyScored = allJobs.length - jobs.length;

  if (jobs.length === 0) {
    return {
      rescored: 0,
      skippedAlreadyScored,
      usedGemini: Boolean(getEffectiveGeminiApiKey()),
    };
  }

  const settings = getSettings();
  let rescored = 0;
  let lastError: string | undefined;

  for (let i = 0; i < jobs.length; i += 8) {
    const slice = jobs.slice(i, i + 8);
    const results = await scoreAndSummarizeJobsBatch(
      profile,
      slice.map((j, idx) => ({
        tempId: String(idx),
        company: j.company,
        title: j.title,
        location: j.location,
        description: j.description,
      })),
    );
    if (lastGeminiError) lastError = lastGeminiError;

    slice.forEach((orig, idx) => {
      const s = results[idx];
      const updated = upsertJob({
        ...orig,
        workModel: s.workModel !== 'unknown' ? s.workModel : orig.workModel,
        matchScore: s.matchScore,
        isRelevant: s.isRelevant && s.matchScore >= settings.minMatchScore,
        aiScored: s.aiScored,
        hebrewSummary: s.hebrewSummary,
        whyItFits: s.whyItFits,
        gapsOrWatchouts: s.gapsOrWatchouts,
        detectedSkills: s.detectedSkills,
        updatedAt: new Date().toISOString(),
      });
      sseBus.emit('application_update', { job: updated });
      rescored++;
    });
  }

  return {
    rescored,
    skippedAlreadyScored,
    usedGemini: Boolean(getEffectiveGeminiApiKey()) && !lastError,
    error: lastError,
  };
}

export async function generateTailoredApplicationPack(
  profile: CandidateProfile,
  job: JobPosting,
  extraQuestions: string[] = [],
  methodUsed = 'prepared',
): Promise<ApplicationPack> {
  const jobLang = detectLanguage(job.description || job.title);
  const packId = uuidv4();
  let tailoredData: TailoredCvData = {
    headline: profile.currentTitle || job.title,
    summary: profile.summary,
    highlightedSkills: profile.skills,
    experience: profile.experience,
    education: profile.education,
  };
  let coverLetter =
    jobLang === 'he'
      ? `שלום רב,\n\nאשמח להגיש מועמדות למשרת ${job.title} ב-${job.company}. הניסיון שלי ב-${profile.skills.slice(0, 5).join(', ')} משתלב מצוין עם דרישות התפקיד.\n\nבברכה,\n${profile.fullName}`
      : `Dear ${job.company} Hiring Team,\n\nI am excited to apply for the ${job.title} position. With my background in ${profile.skills.slice(0, 5).join(', ')}, I am confident I can contribute immediately to your team.\n\nBest regards,\n${profile.fullName}`;

  let screeningAnswers: ScreeningAnswer[] = [
    {
      question: jobLang === 'he' ? 'זמינות לתחילת עבודה / הודעה מוקדמת' : 'Notice period / Availability',
      answer: profile.preferences.noticePeriod || (jobLang === 'he' ? 'גמיש / בהתאם לתיאום' : 'Flexible / Standard notice period'),
    },
    {
      question: jobLang === 'he' ? 'ציפיות שכר' : 'Salary expectations',
      answer: profile.preferences.salaryMinNis
        ? `${profile.preferences.salaryMinNis.toLocaleString()} NIS gross/month`
        : 'Competitive / Open to discuss',
    },
  ];

  if (getEffectiveGeminiApiKey()) {
    interface TailoredPackResponse {
      tailoredCv: TailoredCvData;
      coverLetter: string;
      screeningAnswers: ScreeningAnswer[];
    }

    const prompt = `אתה עורך קורות חיים מקצועי ומגייס טכנולוגי.
המשימה: להתאים את קורות החיים של המועמד ספציפית למשרה המצורפת, לנסח מכתב מקדים ממוקד, ולענות על שאלות סינון נפוצות ושאלות ספציפיות לטופס.

כלל ברזל של אמינות:
- אסור בתכלית האיסור להמציא מעסיקים, תפקידים, תאריכים, תארים או טכנולוגיות שהמועמד לא מכיר!
- התאם את הנוסח באמצעות הדגשת ניסיון אמיתי קיים, סידור מחדש של מיומנויות רלוונטיות, וניסוח תמצית מקצועית שמדברת בשפה של המשרה.
- שפת קורות החיים המותאמים ומכתב המקדים: ${jobLang === 'he' ? 'עברית' : 'אנגלית (תואם לשפת המשרה)'}.

פרופיל המועמד המלא:
${JSON.stringify({
  fullName: profile.fullName,
  currentTitle: profile.currentTitle,
  summary: profile.summary,
  skills: profile.skills,
  experience: profile.experience,
  education: profile.education,
  preferences: profile.preferences,
  rawCvText: profile.rawCvText.slice(0, 6000),
})}

המשרה:
חברה: ${job.company}
כותרת: ${job.title}
מיקום: ${job.location}
תיאור המשרה:
${job.description.slice(0, 4500)}

שאלות סינון נוספות מהטופס (אם קיימות):
${JSON.stringify(extraQuestions)}

החזר JSON תקין במבנה:
{
  "tailoredCv": {
    "headline": "string",
    "summary": "string",
    "highlightedSkills": ["string"],
    "experience": [{"role": "string", "company": "string", "period": "string", "highlights": ["string"]}],
    "education": [{"degree": "string", "institution": "string", "year": "string"}]
  },
  "coverLetter": "string",
  "screeningAnswers": [
    {"question": "string", "answer": "string"}
  ]
}`;

    try {
      const generated = await callGeminiJson<TailoredPackResponse>(prompt);
      if (generated.tailoredCv) {
        tailoredData = {
          headline: generated.tailoredCv.headline || tailoredData.headline,
          summary: generated.tailoredCv.summary || tailoredData.summary,
          highlightedSkills:
            generated.tailoredCv.highlightedSkills?.length > 0
              ? generated.tailoredCv.highlightedSkills
              : tailoredData.highlightedSkills,
          experience:
            generated.tailoredCv.experience?.length > 0 ? generated.tailoredCv.experience : tailoredData.experience,
          education:
            generated.tailoredCv.education?.length > 0 ? generated.tailoredCv.education : tailoredData.education,
        };
      }
      if (generated.coverLetter) coverLetter = generated.coverLetter;
      if (Array.isArray(generated.screeningAnswers) && generated.screeningAnswers.length > 0) {
        screeningAnswers = generated.screeningAnswers;
      }
    } catch (err) {
      console.warn('[Gemini] generateTailoredApplicationPack fell back:', err);
    }
  }

  const html = renderTailoredCvHtml(profile, tailoredData, jobLang);
  const fileBase = `cv_${job.company}_${job.id.slice(0, 8)}`;
  const pdfResult = await generateTailoredCvPdf(html, fileBase, paths.tailoredDir);

  return {
    id: packId,
    jobId: job.id,
    tailoredCvHtml: html,
    tailoredCvPdfPath: pdfResult.pdfPath || pdfResult.htmlPath,
    coverLetter,
    coverLetterLang: jobLang,
    screeningAnswers,
    methodUsed,
    createdAt: new Date().toISOString(),
  };
}

function isHebrewText(s: string): boolean {
  return /[\u0590-\u05FF]/.test(s);
}

function deterministicBilingualFallback(profile: CandidateProfile): {
  searchQueriesHe: string[];
  searchQueriesEn: string[];
  matchKeywords: string[];
} {
  const candidates = [
    ...profile.preferences.targetRoles,
    profile.currentTitle,
    ...profile.experience.slice(0, 3).map((e) => e.role),
    ...profile.skills.slice(0, 10),
  ]
    .flatMap((s) => s.split(/[/|,;()-]+/))
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);

  const heSet = new Set<string>();
  const enSet = new Set<string>();
  const kwSet = new Set<string>();

  for (const item of candidates) {
    const words = item.split(/\s+/).filter((w) => w.length >= 2);
    const shortTerm = words.slice(0, 3).join(' ');
    if (!shortTerm) continue;
    kwSet.add(item);
    for (const w of words) kwSet.add(w);
    if (isHebrewText(shortTerm)) {
      if (heSet.size < 4) heSet.add(shortTerm);
    } else {
      if (enSet.size < 4) enSet.add(shortTerm);
    }
  }

  return {
    searchQueriesHe: Array.from(heSet),
    searchQueriesEn: Array.from(enSet),
    matchKeywords: Array.from(kwSet).slice(0, 25),
  };
}

/**
 * Ensures any CandidateProfile (including previously uploaded or non-tech/Hebrew CVs)
 * has short bilingual Hebrew + English job-board search queries and ATS matching keywords.
 */
export async function ensureBilingualSearchTerms(profile: CandidateProfile): Promise<CandidateProfile> {
  const hasEn = (profile.preferences.searchQueriesEn?.length || 0) > 0;
  const hasKw = (profile.preferences.matchKeywords?.length || 0) > 0;
  if (hasEn && hasKw) return profile;

  let queriesHe = profile.preferences.searchQueriesHe || [];
  let queriesEn = profile.preferences.searchQueriesEn || [];
  let matchKeywords = profile.preferences.matchKeywords || [];

  if (getEffectiveGeminiApiKey()) {
    interface BilingualSearchResponse {
      searchQueriesHe: string[];
      searchQueriesEn: string[];
      matchKeywords: string[];
    }

    const prompt = `אתה מומחה חיפוש עבודה וגיוס בישראל בכל התחומים (הייטק, פסיכולוגיה, משאבי אנוש, פיננסים, משפטים, שיווק, עיצוב, בריאות, תפעול, חינוך ועוד).
קבל פרופיל מועמד/ת והפק מונחי חיפוש קצרים ללוחות דרושים בישראל (LinkedIn Israel, Drushim, Secret Tel Aviv) וכן מילות מפתח להתאמת משרות באתרי חברות באנגלית ובעברית.

פרופיל המועמד/ת:
${JSON.stringify({
  currentTitle: profile.currentTitle,
  targetRoles: profile.preferences.targetRoles,
  skills: profile.skills,
  experienceRoles: profile.experience.map((e) => e.role),
  education: profile.education.map((e) => e.degree),
  preferredIndustries: profile.preferences.preferredIndustries,
  extraNotes: profile.preferences.extraNotes,
  summary: profile.summary.slice(0, 500),
})}

הנחיות קריטיות:
- searchQueriesHe: 4-6 ביטויים קצרים בעברית (1-3 מילים כל אחד) המשלבים התמחות מדויקת וגם חיפושים רחבים ונפוצים בלוחות בישראל (כמו Drushim, AllJobs, JobMaster, שתיל — לעולם לא משפטים ארוכים).
- searchQueriesEn: 4-6 ביטויים קצרים באנגלית (1-3 מילים כל אחד) של התפקידים המקבילים בישראל (כדי למצוא משרות ב-LinkedIn Israel ובחברות הייטק/גלובליות).
- matchKeywords: 15-25 מילות מפתח מקצועיות באנגלית ובעברית (תפקידים קרובים, מילים נרדפות ומיומנויות).

החזר JSON בדיוק במבנה:
{
  "searchQueriesHe": ["string"],
  "searchQueriesEn": ["string"],
  "matchKeywords": ["string"]
}`;

    try {
      const res = await callGeminiJson<BilingualSearchResponse>(prompt);
      if (Array.isArray(res.searchQueriesHe) && res.searchQueriesHe.length > 0) {
        queriesHe = res.searchQueriesHe.map((s) => String(s).trim()).filter(Boolean).slice(0, 6);
      }
      if (Array.isArray(res.searchQueriesEn) && res.searchQueriesEn.length > 0) {
        queriesEn = res.searchQueriesEn.map((s) => String(s).trim()).filter(Boolean).slice(0, 6);
      }
      if (Array.isArray(res.matchKeywords) && res.matchKeywords.length > 0) {
        matchKeywords = res.matchKeywords.map((s) => String(s).trim()).filter(Boolean).slice(0, 30);
      }
    } catch (err) {
      console.warn('[Gemini] ensureBilingualSearchTerms fell back:', err);
    }
  }

  if (queriesEn.length === 0 || matchKeywords.length === 0) {
    const fb = deterministicBilingualFallback(profile);
    if (queriesHe.length === 0) queriesHe = fb.searchQueriesHe;
    if (queriesEn.length === 0) queriesEn = fb.searchQueriesEn;
    if (matchKeywords.length === 0) matchKeywords = fb.matchKeywords;
  }

  const updated: CandidateProfile = {
    ...profile,
    preferences: {
      ...profile.preferences,
      searchQueriesHe: queriesHe,
      searchQueriesEn: queriesEn,
      matchKeywords,
    },
  };
  return saveProfile(updated);
}
