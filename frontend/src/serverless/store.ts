import type {
  ApplicationPack,
  AppSettings,
  CandidateProfile,
  ChatMessage,
  ClarifyingQuestion,
  CompanySource,
  CrawlRun,
  JobPosting,
  UpdateSettingsPayload,
  UserDecision,
} from '../../../shared/types';
import { extractTextFromCvBrowser } from './cvParserBrowser';
import {
  applyQuestionAnswerToProfileBrowser,
  continueInterviewChatBrowser,
  generateTailoredPackBrowser,
  ocrCvWithGeminiBrowser,
  parseCvAndFindGapsBrowser,
  scoreAndSummarizeJobsBrowser,
} from './geminiBrowser';

const KEYS = {
  profile: 'jobpulse_sl_profile',
  questions: 'jobpulse_sl_questions',
  chat: 'jobpulse_sl_chat',
  jobs: 'jobpulse_sl_jobs',
  packs: 'jobpulse_sl_packs',
  sources: 'jobpulse_sl_sources',
  runs: 'jobpulse_sl_runs',
  settings: 'jobpulse_sl_settings',
  geminiKey: 'jobpulse_sl_gemini_key',
  githubPat: 'jobpulse_sl_github_pat',
  githubRepo: 'jobpulse_sl_github_repo',
};

function genId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  localStorage.setItem(key, JSON.stringify(value));
}

export function detectDefaultGithubRepo(): string {
  const saved = localStorage.getItem(KEYS.githubRepo);
  if (saved) return saved;
  const host = window.location.hostname;
  const pathSeg = window.location.pathname.split('/').filter(Boolean)[0];
  if (host.endsWith('.github.io') && pathSeg) {
    return `${host.replace('.github.io', '')}/${pathSeg}`;
  }
  return 'mdg453/jobpulse-il';
}

export function getGithubIntegration(): { repo: string; token: string } {
  return {
    repo: detectDefaultGithubRepo(),
    token: localStorage.getItem(KEYS.githubPat) || '',
  };
}

export function setGithubIntegration(repo: string, token: string): void {
  if (repo.trim()) localStorage.setItem(KEYS.githubRepo, repo.trim());
  if (token.trim()) localStorage.setItem(KEYS.githubPat, token.trim());
  else localStorage.removeItem(KEYS.githubPat);
}

export function getServerlessGeminiKey(): string {
  return localStorage.getItem(KEYS.geminiKey) || '';
}

export function getServerlessSettings(): AppSettings {
  const stored = readJson<Partial<AppSettings>>(KEYS.settings, {});
  const key = getServerlessGeminiKey();
  const rawModel = stored.geminiModel || 'gemini-4-hydrogen';
  const normalizedModel =
    rawModel === 'gemini-2.5-flash' || rawModel === 'gemini-2.0-flash' ? 'gemini-4-hydrogen' : rawModel;
  return {
    geminiApiKeyMasked: key ? (key.length > 8 ? `${key.slice(0, 4)}••••${key.slice(-4)}` : '••••') : '',
    hasGeminiKey: Boolean(key),
    geminiModel: normalizedModel,
    crawlIntervalMinutes: stored.crawlIntervalMinutes || 60,
    crawlerEnabled: stored.crawlerEnabled ?? true,
    minMatchScore: stored.minMatchScore ?? 55,
    freshnessHours: stored.freshnessHours ?? 24,
    applyMode: stored.applyMode || 'assisted',
    includeRemoteGlobal: stored.includeRemoteGlobal ?? true,
    smtpHost: '',
    smtpPort: 587,
    smtpUser: '',
    hasSmtpPass: false,
    smtpFrom: '',
  };
}

export function updateServerlessSettings(payload: UpdateSettingsPayload): AppSettings {
  if (payload.geminiApiKey !== undefined) {
    if (payload.geminiApiKey.trim()) localStorage.setItem(KEYS.geminiKey, payload.geminiApiKey.trim());
    else localStorage.removeItem(KEYS.geminiKey);
  }
  const current = getServerlessSettings();
  const next = {
    ...current,
    ...(payload.geminiModel !== undefined ? { geminiModel: payload.geminiModel } : {}),
    ...(payload.crawlIntervalMinutes !== undefined ? { crawlIntervalMinutes: payload.crawlIntervalMinutes } : {}),
    ...(payload.crawlerEnabled !== undefined ? { crawlerEnabled: payload.crawlerEnabled } : {}),
    ...(payload.minMatchScore !== undefined ? { minMatchScore: payload.minMatchScore } : {}),
    ...(payload.freshnessHours !== undefined ? { freshnessHours: payload.freshnessHours } : {}),
    ...(payload.applyMode !== undefined ? { applyMode: payload.applyMode } : {}),
    ...(payload.includeRemoteGlobal !== undefined ? { includeRemoteGlobal: payload.includeRemoteGlobal } : {}),
  };
  writeJson(KEYS.settings, next);
  return getServerlessSettings();
}

export function getServerlessProfileBundle(): {
  profile: CandidateProfile | null;
  questions: ClarifyingQuestion[];
  chat: ChatMessage[];
} {
  return {
    profile: readJson<CandidateProfile | null>(KEYS.profile, null),
    questions: readJson<ClarifyingQuestion[]>(KEYS.questions, []),
    chat: readJson<ChatMessage[]>(KEYS.chat, []),
  };
}

export function resetServerlessHistory(): void {
  localStorage.removeItem(KEYS.jobs);
  localStorage.removeItem(KEYS.packs);
  localStorage.removeItem(KEYS.runs);
}

export async function uploadCvServerless(file: File, onProgress?: (msg: string) => void) {
  const settings = getServerlessSettings();
  const apiKey = getServerlessGeminiKey();
  const ocrFallback = apiKey.trim()
    ? (f: File, mimeType: string) => ocrCvWithGeminiBrowser(f, mimeType, apiKey, settings.geminiModel)
    : undefined;
  const parsed = await extractTextFromCvBrowser(file, ocrFallback, onProgress);
  onProgress?.('מנתח את פרטי קורות החיים ומכין פרופיל התאמה...');
  const { profile, questions, usedFallback } = await parseCvAndFindGapsBrowser(
    parsed.text,
    file.name,
    parsed.language,
    apiKey,
    settings.geminiModel,
  );
  const greeting: ChatMessage = {
    id: genId(),
    role: 'assistant',
    content: usedFallback
      ? `קראתי את קורות החיים (${file.name}) ואיפסתי את היסטוריית המשרות הקודמת. כדי להפעיל ניתוח AI מתקדם ותקצירים חכמים בדפדפן, הדבק מפתח Gemini API בהגדרות.`
      : `ניתחתי את קורות החיים החדשים שלך (${file.name}) עם Gemini AI ואיפסתי את היסטוריית המשרות הקודמת! זיהיתי ${profile.skills.length} מיומנויות והכנתי ${questions.length} שאלות קצרות רק על פרטים שחסרים בקו"ח.`,
    createdAt: new Date().toISOString(),
  };

  resetServerlessHistory();
  writeJson(KEYS.profile, profile);
  writeJson(KEYS.questions, questions);
  writeJson(KEYS.chat, [greeting]);

  return { profile, questions, chat: [greeting], usedFallback, historyReset: true, crawlStarted: true };
}

export function bulkAnswerServerless(answers: Record<string, string>) {
  const bundle = getServerlessProfileBundle();
  if (!bundle.profile) throw new Error('טרם הועלו קורות חיים.');
  let profile = bundle.profile;
  const now = new Date().toISOString();

  const updatedQuestions = bundle.questions.map((q) => {
    const ans = answers[q.id]?.trim();
    if (!ans) return q;
    profile = applyQuestionAnswerToProfileBrowser(profile, q.fieldKey, ans);
    return { ...q, answer: ans, answeredAt: now };
  });

  writeJson(KEYS.profile, profile);
  writeJson(KEYS.questions, updatedQuestions);
  return { profile, questions: updatedQuestions };
}

export async function sendChatServerless(message: string) {
  const bundle = getServerlessProfileBundle();
  if (!bundle.profile) throw new Error('העלה קורות חיים קודם.');

  const userMsg: ChatMessage = {
    id: genId(),
    role: 'user',
    content: message,
    createdAt: new Date().toISOString(),
  };
  const nextChat = [...bundle.chat, userMsg];
  const settings = getServerlessSettings();
  const res = await continueInterviewChatBrowser(
    bundle.profile,
    bundle.questions,
    nextChat,
    message,
    getServerlessGeminiKey(),
    settings.geminiModel,
  );
  const assistantMsg: ChatMessage = {
    id: genId(),
    role: 'assistant',
    content: res.replyHe,
    createdAt: new Date().toISOString(),
  };
  const finalChat = [...nextChat, assistantMsg];
  writeJson(KEYS.profile, res.updatedProfile);
  writeJson(KEYS.chat, finalChat);
  return { profile: res.updatedProfile, chat: finalChat };
}

interface SnapshotPayload {
  generatedAt: string;
  run: CrawlRun;
  sources: CompanySource[];
  jobs: Array<{
    id: string;
    dedupKey: string;
    externalId: string;
    source: string;
    atsType: JobPosting['atsType'];
    company: string;
    title: string;
    location: string;
    workModel: JobPosting['workModel'];
    publishedAt: string;
    firstSeenAt: string;
    isExactTimestamp: boolean;
    url: string;
    applyUrl: string;
    applyEmail?: string;
    description: string;
  }>;
}

export async function loadSnapshotAndScore(forceRescore = false): Promise<{
  jobs: JobPosting[];
  sources: CompanySource[];
  runs: CrawlRun[];
  generatedAt: string | null;
}> {
  const baseUrl = import.meta.env.BASE_URL || './';
  const snapshotUrl = `${baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`}data/jobs-snapshot.json?t=${Date.now()}`;

  let snapshot: SnapshotPayload | null = null;
  try {
    const res = await fetch(snapshotUrl);
    if (res.ok) {
      snapshot = (await res.json()) as SnapshotPayload;
    }
  } catch {
    // ignore if missing
  }

  const storedJobs = readJson<JobPosting[]>(KEYS.jobs, []);
  const byDedup = new Map(storedJobs.map((j) => [j.dedupKey, j]));
  const existingUrlSet = new Set(
    storedJobs
      .map((j) => j.url.split('?')[0].replace(/\/+$/, '').toLowerCase())
      .filter(Boolean),
  );
  const { profile } = getServerlessProfileBundle();
  const settings = getServerlessSettings();
  const apiKey = getServerlessGeminiKey();

  if (snapshot) {
    writeJson(KEYS.sources, snapshot.sources);
    const runs = readJson<CrawlRun[]>(KEYS.runs, []);
    if (!runs.some((r) => r.id === snapshot!.run.id)) {
      writeJson(KEYS.runs, [snapshot.run, ...runs].slice(0, 15));
    }

    const toScore: SnapshotPayload['jobs'] = [];
    for (const raw of snapshot.jobs) {
      const existing = byDedup.get(raw.dedupKey);
      const normUrl = raw.url.split('?')[0].replace(/\/+$/, '').toLowerCase();
      if ((!existing && !existingUrlSet.has(normUrl)) || forceRescore) {
        toScore.push(raw);
      }
    }

    // Stage 1: Filter out blocked companies & require >= 1 keyword hit when profile has keywords (before Stage 2 Gemini)
    const blocked = (profile?.preferences.blockedCompanies || []).map((b) => b.toLowerCase().trim()).filter(Boolean);
    const keywords = [
      ...(profile?.preferences.matchKeywords || []),
      ...(profile?.preferences.searchQueriesEn || []),
      ...(profile?.preferences.searchQueriesHe || []),
      ...(profile?.preferences.targetRoles || []),
      profile?.currentTitle || '',
      ...(profile?.skills.slice(0, 15) || []),
    ]
      .join(' ')
      .toLowerCase()
      .split(/[\s,;/|()]+/)
      .filter((w) => w.length >= 2);

    const prioritized = toScore
      .filter((j) => !blocked.some((b) => j.company.toLowerCase().includes(b)))
      .map((j) => {
        const hay = `${j.title} ${j.description.slice(0, 1200)}`.toLowerCase();
        const hits = keywords.filter((kw) => hay.includes(kw)).length;
        return { j, hits };
      })
      .filter((x) => keywords.length === 0 || x.hits > 0)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 60)
      .map((x) => x.j);

    for (let i = 0; i < prioritized.length; i += 8) {
      const batch = prioritized.slice(i, i + 8);
      const scored = await scoreAndSummarizeJobsBrowser(
        profile,
        batch.map((b, idx) => ({
          tempId: String(idx),
          company: b.company,
          title: b.title,
          location: b.location,
          description: b.description,
        })),
        apiKey,
        settings.geminiModel,
      );

      batch.forEach((raw, idx) => {
        const s = scored[idx];
        const prev = byDedup.get(raw.dedupKey);
        byDedup.set(raw.dedupKey, {
          ...raw,
          id: prev?.id || raw.id,
          workModel: s.workModel !== 'unknown' ? s.workModel : raw.workModel,
          matchScore: s.matchScore,
          isRelevant: s.isRelevant && s.matchScore >= settings.minMatchScore,
          hebrewSummary: s.hebrewSummary,
          whyItFits: s.whyItFits,
          gapsOrWatchouts: s.gapsOrWatchouts,
          detectedSkills: s.detectedSkills,
          userDecision: prev?.userDecision || 'pending',
          applicationStatus: prev?.applicationStatus || 'none',
          applicationLog: prev?.applicationLog,
          hasPack: prev?.hasPack,
          updatedAt: new Date().toISOString(),
        });
      });
    }
  }

  const finalJobs = Array.from(byDedup.values()).sort(
    (a, b) => b.matchScore - a.matchScore || Date.parse(b.publishedAt) - Date.parse(a.publishedAt),
  );
  writeJson(KEYS.jobs, finalJobs.slice(0, 250));

  return {
    jobs: finalJobs,
    sources: readJson<CompanySource[]>(KEYS.sources, []),
    runs: readJson<CrawlRun[]>(KEYS.runs, []),
    generatedAt: snapshot?.generatedAt || null,
  };
}

export function listJobsServerless(hours = 24): JobPosting[] {
  const jobs = readJson<JobPosting[]>(KEYS.jobs, []);
  if (!hours) return jobs;
  const cutoff = Date.now() - hours * 3600 * 1000;
  return jobs.filter((j) => Date.parse(j.publishedAt) >= cutoff || (!j.isExactTimestamp && Date.parse(j.firstSeenAt) >= cutoff));
}

export function setJobDecisionServerless(id: string, decision: UserDecision): JobPosting {
  const jobs = readJson<JobPosting[]>(KEYS.jobs, []);
  const next = jobs.map((j) => (j.id === id ? { ...j, userDecision: decision, updatedAt: new Date().toISOString() } : j));
  writeJson(KEYS.jobs, next);
  return next.find((j) => j.id === id)!;
}

export function setJobStatusServerless(id: string, status: JobPosting['applicationStatus'], log?: string): JobPosting {
  const jobs = readJson<JobPosting[]>(KEYS.jobs, []);
  const next = jobs.map((j) =>
    j.id === id
      ? { ...j, applicationStatus: status, applicationLog: log ?? j.applicationLog, updatedAt: new Date().toISOString() }
      : j,
  );
  writeJson(KEYS.jobs, next);
  return next.find((j) => j.id === id)!;
}

export function getPackServerless(jobId: string): ApplicationPack | null {
  const packs = readJson<Record<string, ApplicationPack>>(KEYS.packs, {});
  return packs[jobId] || null;
}

export async function preparePackServerless(jobId: string): Promise<{ job: JobPosting; pack: ApplicationPack }> {
  const jobs = readJson<JobPosting[]>(KEYS.jobs, []);
  const job = jobs.find((j) => j.id === jobId);
  const { profile } = getServerlessProfileBundle();
  if (!job) throw new Error('המשרה לא נמצאה');
  if (!profile) throw new Error('העלה קורות חיים לפני הכנת חבילת הגשה.');

  const settings = getServerlessSettings();
  const pack = await generateTailoredPackBrowser(profile, job, getServerlessGeminiKey(), settings.geminiModel);

  const packs = readJson<Record<string, ApplicationPack>>(KEYS.packs, {});
  packs[jobId] = pack;
  writeJson(KEYS.packs, packs);

  const updatedJobs = jobs.map((j) => (j.id === jobId ? { ...j, hasPack: true, updatedAt: new Date().toISOString() } : j));
  writeJson(KEYS.jobs, updatedJobs);
  return { job: updatedJobs.find((j) => j.id === jobId)!, pack };
}

export async function applyBatchServerless(jobIds: string[]): Promise<void> {
  const { repo, token } = getGithubIntegration();
  const settings = getServerlessSettings();

  for (const id of jobIds) {
    setJobDecisionServerless(id, 'approved');
    setJobStatusServerless(id, 'tailoring', 'מכין קורות חיים מותאמים (להדפסה/PDF), מכתב מקדים ותשובות סינון...');
    const { job } = await preparePackServerless(id);

    if (token && repo && job.atsType !== 'linkedin' && job.atsType !== 'drushim') {
      try {
        const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/auto-apply.yml/dispatches`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            ref: 'main',
            inputs: {
              job_url: job.applyUrl || job.url,
              company: job.company,
              title: job.title,
              ats_type: job.atsType,
              apply_mode: settings.applyMode,
            },
          }),
        });
        if (res.ok) {
          setJobStatusServerless(
            id,
            'applying',
            'חבילת ההגשה מוכנה בדפדפן, ובמקביל נשלחה משימת הגשה אוטומטית דרך GitHub Actions!',
          );
          continue;
        }
      } catch {
        // fall through to ready_for_manual_submit
      }
    }

    setJobStatusServerless(
      id,
      'ready_for_manual_submit',
      'חבילת ההגשה (קו"ח מותאמים + מכתב מקדים + תשובות) מוכנה! לחץ על "פתח טופס הגשה" כדי להגיש בקליק.',
    );
  }
}

export async function triggerCloudCrawlDispatch(): Promise<boolean> {
  const { repo, token } = getGithubIntegration();
  if (!token || !repo) return false;
  const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/deploy-pages.yml/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ref: 'main' }),
  });
  return res.ok;
}
