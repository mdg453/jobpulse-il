export type WorkModel = 'remote' | 'hybrid' | 'onsite' | 'unknown';

export type AtsType =
  | 'greenhouse'
  | 'lever'
  | 'comeet'
  | 'ashby'
  | 'workable'
  | 'linkedin'
  | 'drushim'
  | 'alljobs'
  | 'jobmaster'
  | 'shatil'
  | 'jobnet'
  | 'gov_il'
  | 'secret_tel_aviv'
  | 'remotive'
  | 'workday'
  | 'smartrecruiters'
  | 'amazon_jobs'
  | 'microsoft_careers'
  | 'auto'
  | 'custom_url';

export type UserDecision = 'pending' | 'approved' | 'rejected';

export type ApplicationStatus =
  | 'none'
  | 'queued'
  | 'tailoring'
  | 'applying'
  | 'submitted'
  | 'ready_for_manual_submit'
  | 'needs_human_action'
  | 'failed';

export type ApplyMode = 'assisted' | 'auto_open_ats';

export interface ExperienceItem {
  role: string;
  company: string;
  period: string;
  highlights: string[];
}

export interface EducationItem {
  degree: string;
  institution: string;
  year: string;
}

export interface CandidatePreferences {
  targetRoles: string[];
  searchQueriesHe?: string[];
  searchQueriesEn?: string[];
  matchKeywords?: string[];
  seniority: string;
  workModels: WorkModel[];
  locations: string[];
  salaryMinNis?: number;
  salaryMaxNis?: number;
  noticePeriod?: string;
  languages: string[];
  blockedCompanies: string[];
  preferredIndustries: string[];
  dealBreakers: string[];
  workAuthorization?: string;
  extraNotes?: string;
}

export interface CandidateProfile {
  rawCvText: string;
  cvFilename: string;
  cvLanguage: 'he' | 'en';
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
  experience: ExperienceItem[];
  education: EducationItem[];
  preferences: CandidatePreferences;
  updatedAt: string;
}

export interface ClarifyingQuestion {
  id: string;
  fieldKey: string;
  questionHe: string;
  reasonHe: string;
  inputType: 'text' | 'select' | 'multiselect' | 'number_range';
  suggestedOptions: string[];
  answer?: string;
  createdAt: string;
  answeredAt?: string;
}

export interface ChatMessage {
  id: string;
  role: 'assistant' | 'user';
  content: string;
  createdAt: string;
}

export interface CompanySource {
  id: string;
  name: string;
  atsType: AtsType;
  identifier: string;
  url: string;
  enabled: boolean;
  lastStatus?: 'ok' | 'warning' | 'error' | 'idle';
  lastCount: number;
  lastError?: string;
  updatedAt: string;
}

export interface JobPosting {
  id: string;
  dedupKey: string;
  externalId: string;
  source: string;
  atsType: AtsType;
  company: string;
  title: string;
  location: string;
  workModel: WorkModel;
  publishedAt: string;
  firstSeenAt: string;
  isExactTimestamp: boolean;
  url: string;
  applyUrl: string;
  applyEmail?: string;
  description: string;
  matchScore: number;
  isRelevant: boolean;
  hebrewSummary: string;
  whyItFits: string[];
  gapsOrWatchouts: string[];
  detectedSkills: string[];
  userDecision: UserDecision;
  applicationStatus: ApplicationStatus;
  applicationLog?: string;
  updatedAt: string;
  hasPack?: boolean;
  aiScored?: boolean;
}

export interface ScreeningAnswer {
  question: string;
  answer: string;
}

export interface ApplicationPack {
  id: string;
  jobId: string;
  tailoredCvHtml: string;
  tailoredCvPdfPath?: string;
  coverLetter: string;
  coverLetterLang: 'he' | 'en';
  screeningAnswers: ScreeningAnswer[];
  methodUsed: string;
  screenshotPath?: string;
  createdAt: string;
}

export interface CrawlSourceStat {
  sourceId: string;
  name: string;
  atsType: AtsType;
  fetched: number;
  within24h: number;
  matched: number;
  status: 'ok' | 'warning' | 'error';
  error?: string;
}

export interface CrawlRun {
  id: string;
  startedAt: string;
  finishedAt?: string;
  status: 'running' | 'completed' | 'failed';
  totalFetched: number;
  within24hCount: number;
  matchedCount: number;
  sourceStats: CrawlSourceStat[];
  error?: string;
}

export interface AppSettings {
  geminiApiKeyMasked: string;
  hasGeminiKey: boolean;
  geminiModel: string;
  crawlIntervalMinutes: number;
  crawlerEnabled: boolean;
  minMatchScore: number;
  freshnessHours: number;
  applyMode: ApplyMode;
  includeRemoteGlobal: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  hasSmtpPass: boolean;
  smtpFrom: string;
}

export interface UpdateSettingsPayload {
  geminiApiKey?: string;
  geminiModel?: string;
  crawlIntervalMinutes?: number;
  crawlerEnabled?: boolean;
  minMatchScore?: number;
  freshnessHours?: number;
  applyMode?: ApplyMode;
  includeRemoteGlobal?: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpUser?: string;
  smtpPass?: string;
  smtpFrom?: string;
}

export type SseEventType =
  | 'connected'
  | 'history_reset'
  | 'crawl_started'
  | 'crawl_progress'
  | 'job_discovered'
  | 'crawl_finished'
  | 'application_update';

export interface SsePayload {
  type: SseEventType;
  timestamp: string;
  data: Record<string, unknown>;
}

export interface GeminiModelOption {
  id: string;
  label: string;
}

export const GEMINI_MODEL_OPTIONS: GeminiModelOption[] = [
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (מומלץ — כללי, מהיר וזמין בחינם)' },
  { id: 'gemini-4-argon', label: 'Gemini 4 Argon (חכם ויעיל)' },
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon (ניתוח עמוק)' },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon (דגל — החזק ביותר)' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (מהיר ומדויק)' },
  { id: 'gemini-3.7-flash', label: 'Gemini 3.7 Flash' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite (הכי מהיר וחסכוני)' },
];
