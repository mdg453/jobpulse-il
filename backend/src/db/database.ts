import { DatabaseSync } from 'node:sqlite';
import { config, ensureDataDirs, paths } from '../config.js';
import { DEFAULT_ISRAELI_SOURCES } from '../crawlers/israeliCompanies.js';
import type {
  ApplicationPack,
  ApplicationStatus,
  AppSettings,
  AtsType,
  CandidateProfile,
  ChatMessage,
  ClarifyingQuestion,
  CompanySource,
  CrawlRun,
  CrawlSourceStat,
  JobPosting,
  ScreeningAnswer,
  UpdateSettingsPayload,
  UserDecision,
  WorkModel,
} from '../../../shared/types.js';

let dbInstance: DatabaseSync | null = null;

export function initDatabase(customPath?: string): DatabaseSync {
  if (dbInstance && !customPath) return dbInstance;
  if (!customPath) ensureDataDirs();

  const db = new DatabaseSync(customPath || paths.dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      data_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS clarifying_questions (
      id TEXT PRIMARY KEY,
      field_key TEXT NOT NULL,
      question_he TEXT NOT NULL,
      reason_he TEXT NOT NULL,
      input_type TEXT NOT NULL,
      suggested_options_json TEXT NOT NULL,
      answer TEXT,
      created_at TEXT NOT NULL,
      answered_at TEXT
    );

    CREATE TABLE IF NOT EXISTS interview_chat (
      id TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sources (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      ats_type TEXT NOT NULL,
      identifier TEXT NOT NULL,
      url TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_status TEXT DEFAULT 'idle',
      last_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      dedup_key TEXT UNIQUE NOT NULL,
      external_id TEXT NOT NULL,
      source TEXT NOT NULL,
      ats_type TEXT NOT NULL,
      company TEXT NOT NULL,
      title TEXT NOT NULL,
      location TEXT NOT NULL,
      work_model TEXT NOT NULL,
      published_at TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      is_exact_timestamp INTEGER NOT NULL DEFAULT 1,
      url TEXT NOT NULL,
      apply_url TEXT NOT NULL,
      apply_email TEXT,
      description TEXT NOT NULL,
      match_score INTEGER NOT NULL DEFAULT 0,
      is_relevant INTEGER NOT NULL DEFAULT 0,
      ai_scored INTEGER NOT NULL DEFAULT 0,
      hebrew_summary TEXT NOT NULL DEFAULT '',
      why_it_fits_json TEXT NOT NULL DEFAULT '[]',
      gaps_json TEXT NOT NULL DEFAULT '[]',
      detected_skills_json TEXT NOT NULL DEFAULT '[]',
      user_decision TEXT NOT NULL DEFAULT 'pending',
      application_status TEXT NOT NULL DEFAULT 'none',
      application_log TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_jobs_published ON jobs(published_at DESC);
    CREATE INDEX IF NOT EXISTS idx_jobs_decision ON jobs(user_decision);
  `);

  // Safe migration for existing DBs: add ai_scored column and backfill already AI-analyzed jobs
  const jobCols = db.prepare('PRAGMA table_info(jobs)').all() as Array<{ name?: string }>;
  if (!jobCols.some((c) => c.name === 'ai_scored')) {
    db.exec('ALTER TABLE jobs ADD COLUMN ai_scored INTEGER NOT NULL DEFAULT 0;');
    db.exec(`
      UPDATE jobs
      SET ai_scored = 1
      WHERE hebrew_summary != ''
        AND hebrew_summary NOT LIKE '%ניתוח בסיסי%'
        AND hebrew_summary NOT LIKE '%תקציר בסיסי%';
    `);
  }

  db.exec(`

    CREATE TABLE IF NOT EXISTS application_packs (
      id TEXT PRIMARY KEY,
      job_id TEXT UNIQUE NOT NULL,
      tailored_cv_html TEXT NOT NULL,
      tailored_cv_pdf_path TEXT,
      cover_letter TEXT NOT NULL,
      cover_letter_lang TEXT NOT NULL,
      screening_answers_json TEXT NOT NULL DEFAULT '[]',
      method_used TEXT NOT NULL DEFAULT '',
      screenshot_path TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS crawl_runs (
      id TEXT PRIMARY KEY,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      status TEXT NOT NULL,
      total_fetched INTEGER NOT NULL DEFAULT 0,
      within_24h_count INTEGER NOT NULL DEFAULT 0,
      matched_count INTEGER NOT NULL DEFAULT 0,
      source_stats_json TEXT NOT NULL DEFAULT '[]',
      error TEXT
    );
  `);

  seedDefaultSources(db);
  seedDefaultSettings(db);

  // Clean up any foreign/stale jobs that leaked from global Playwright career portals before strict filtering
  db.exec(`
    DELETE FROM jobs
    WHERE (
      ats_type IN ('microsoft_careers', 'custom_url')
      AND user_decision = 'pending'
      AND (
        LOWER(title) LIKE '%india%'
        OR LOWER(title) LIKE '%telangana%'
        OR LOWER(title) LIKE '%hyderabad%'
        OR LOWER(title) LIKE '%month ago%'
        OR LOWER(title) LIKE '%months ago%'
        OR LOWER(title) LIKE '%days ago%'
      )
    )
    OR LOWER(TRIM(title)) IN ('apply', 'apply now', 'learn more', 'read more', 'croatian');
  `);

  if (!customPath) {
    dbInstance = db;
  }
  return db;
}

export function getDb(): DatabaseSync {
  return dbInstance ?? initDatabase();
}

export function setDbForTesting(db: DatabaseSync): void {
  dbInstance = db;
}

function seedDefaultSources(db: DatabaseSync): void {
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO sources (id, name, ats_type, identifier, url, enabled, last_status, last_count, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'idle', 0, ?)
  `);
  for (const s of DEFAULT_ISRAELI_SOURCES) {
    stmt.run(s.id, s.name, s.atsType, s.identifier, s.url, s.enabled ? 1 : 0, now);
  }
}

function seedDefaultSettings(db: DatabaseSync): void {
  const defaults: Record<string, string> = {
    geminiModel: 'gemini-4-hydrogen',
    crawlIntervalMinutes: String(config.defaultCrawlIntervalMinutes),
    crawlerEnabled: 'true',
    minMatchScore: '55',
    freshnessHours: '24',
    applyMode: 'assisted',
    includeRemoteGlobal: 'true',
    smtpHost: '',
    smtpPort: '587',
    smtpUser: '',
    smtpPass: '',
    smtpFrom: '',
  };
  const stmt = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(defaults)) {
    stmt.run(k, v);
  }
  db.prepare(
    `UPDATE settings SET value = 'gemini-4-hydrogen'
     WHERE key = 'geminiModel' AND value IN ('gemini-2.5-flash', 'gemini-2.0-flash')`,
  ).run();
}

function getSettingRaw(db: DatabaseSync, key: string): string {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value?: string } | undefined;
  return row?.value ?? '';
}

function setSettingRaw(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    value,
  );
}

export function getEffectiveGeminiApiKey(): string {
  const db = getDb();
  const stored = getSettingRaw(db, 'geminiApiKey').trim();
  return stored || config.geminiApiKeyEnv.trim();
}

export function getSmtpCredentials(): {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
} {
  const db = getDb();
  return {
    host: getSettingRaw(db, 'smtpHost'),
    port: Number(getSettingRaw(db, 'smtpPort') || 587),
    user: getSettingRaw(db, 'smtpUser'),
    pass: getSettingRaw(db, 'smtpPass'),
    from: getSettingRaw(db, 'smtpFrom') || getSettingRaw(db, 'smtpUser'),
  };
}

function maskSecret(secret: string): string {
  if (!secret) return '';
  if (secret.length <= 8) return '••••••••';
  return `${secret.slice(0, 4)}••••${secret.slice(-4)}`;
}

export function getSettings(): AppSettings {
  const db = getDb();
  const key = getEffectiveGeminiApiKey();
  const smtpPass = getSettingRaw(db, 'smtpPass');
  return {
    geminiApiKeyMasked: maskSecret(key),
    hasGeminiKey: Boolean(key),
    geminiModel: getSettingRaw(db, 'geminiModel') || 'gemini-4-hydrogen',
    crawlIntervalMinutes: Number(getSettingRaw(db, 'crawlIntervalMinutes') || 30),
    crawlerEnabled: getSettingRaw(db, 'crawlerEnabled') !== 'false',
    minMatchScore: Number(getSettingRaw(db, 'minMatchScore') || 55),
    freshnessHours: Number(getSettingRaw(db, 'freshnessHours') || 24),
    applyMode: (getSettingRaw(db, 'applyMode') as AppSettings['applyMode']) || 'assisted',
    includeRemoteGlobal: getSettingRaw(db, 'includeRemoteGlobal') !== 'false',
    smtpHost: getSettingRaw(db, 'smtpHost'),
    smtpPort: Number(getSettingRaw(db, 'smtpPort') || 587),
    smtpUser: getSettingRaw(db, 'smtpUser'),
    hasSmtpPass: Boolean(smtpPass),
    smtpFrom: getSettingRaw(db, 'smtpFrom'),
  };
}

export function updateSettings(payload: UpdateSettingsPayload): AppSettings {
  const db = getDb();
  if (payload.geminiApiKey !== undefined) setSettingRaw(db, 'geminiApiKey', payload.geminiApiKey.trim());
  if (payload.geminiModel !== undefined) setSettingRaw(db, 'geminiModel', payload.geminiModel.trim());
  if (payload.crawlIntervalMinutes !== undefined)
    setSettingRaw(db, 'crawlIntervalMinutes', String(Math.max(5, Math.min(1440, payload.crawlIntervalMinutes))));
  if (payload.crawlerEnabled !== undefined) setSettingRaw(db, 'crawlerEnabled', String(payload.crawlerEnabled));
  if (payload.minMatchScore !== undefined)
    setSettingRaw(db, 'minMatchScore', String(Math.max(0, Math.min(100, payload.minMatchScore))));
  if (payload.freshnessHours !== undefined)
    setSettingRaw(db, 'freshnessHours', String(Math.max(1, Math.min(168, payload.freshnessHours))));
  if (payload.applyMode !== undefined) setSettingRaw(db, 'applyMode', payload.applyMode);
  if (payload.includeRemoteGlobal !== undefined)
    setSettingRaw(db, 'includeRemoteGlobal', String(payload.includeRemoteGlobal));
  if (payload.smtpHost !== undefined) setSettingRaw(db, 'smtpHost', payload.smtpHost.trim());
  if (payload.smtpPort !== undefined) setSettingRaw(db, 'smtpPort', String(payload.smtpPort));
  if (payload.smtpUser !== undefined) setSettingRaw(db, 'smtpUser', payload.smtpUser.trim());
  if (payload.smtpPass !== undefined) setSettingRaw(db, 'smtpPass', payload.smtpPass);
  if (payload.smtpFrom !== undefined) setSettingRaw(db, 'smtpFrom', payload.smtpFrom.trim());
  return getSettings();
}

export function getProfile(): CandidateProfile | null {
  const db = getDb();
  const row = db.prepare('SELECT data_json FROM profile WHERE id = 1').get() as { data_json?: string } | undefined;
  if (!row?.data_json) return null;
  return JSON.parse(row.data_json) as CandidateProfile;
}

export function saveProfile(profile: CandidateProfile): CandidateProfile {
  const db = getDb();
  const updated: CandidateProfile = { ...profile, updatedAt: new Date().toISOString() };
  db.prepare(
    `INSERT INTO profile (id, data_json, updated_at) VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at`,
  ).run(JSON.stringify(updated), updated.updatedAt);
  return updated;
}

export function replaceClarifyingQuestions(questions: ClarifyingQuestion[]): ClarifyingQuestion[] {
  const db = getDb();
  db.exec('DELETE FROM clarifying_questions');
  const stmt = db.prepare(`
    INSERT INTO clarifying_questions
      (id, field_key, question_he, reason_he, input_type, suggested_options_json, answer, created_at, answered_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const q of questions) {
    stmt.run(
      q.id,
      q.fieldKey,
      q.questionHe,
      q.reasonHe,
      q.inputType,
      JSON.stringify(q.suggestedOptions || []),
      q.answer ?? null,
      q.createdAt,
      q.answeredAt ?? null,
    );
  }
  return getClarifyingQuestions();
}

export function getClarifyingQuestions(): ClarifyingQuestion[] {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM clarifying_questions ORDER BY created_at ASC').all() as Array<
    Record<string, unknown>
  >;
  return rows.map((r) => ({
    id: String(r.id),
    fieldKey: String(r.field_key),
    questionHe: String(r.question_he),
    reasonHe: String(r.reason_he),
    inputType: String(r.input_type) as ClarifyingQuestion['inputType'],
    suggestedOptions: JSON.parse(String(r.suggested_options_json || '[]')) as string[],
    answer: r.answer != null ? String(r.answer) : undefined,
    createdAt: String(r.created_at),
    answeredAt: r.answered_at != null ? String(r.answered_at) : undefined,
  }));
}

export function answerClarifyingQuestion(id: string, answer: string): ClarifyingQuestion | null {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('UPDATE clarifying_questions SET answer = ?, answered_at = ? WHERE id = ?').run(answer, now, id);
  const all = getClarifyingQuestions();
  return all.find((q) => q.id === id) ?? null;
}

export function getChatMessages(): ChatMessage[] {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM interview_chat ORDER BY created_at ASC').all() as Array<
    Record<string, unknown>
  >;
  return rows.map((r) => ({
    id: String(r.id),
    role: String(r.role) as ChatMessage['role'],
    content: String(r.content),
    createdAt: String(r.created_at),
  }));
}

export function addChatMessage(msg: ChatMessage): ChatMessage {
  const db = getDb();
  db.prepare('INSERT INTO interview_chat (id, role, content, created_at) VALUES (?, ?, ?, ?)').run(
    msg.id,
    msg.role,
    msg.content,
    msg.createdAt,
  );
  return msg;
}

export function clearChatMessages(): void {
  getDb().exec('DELETE FROM interview_chat');
}

export function resetJobsAndHistory(): { deletedJobs: number; deletedPacks: number; deletedRuns: number } {
  const db = getDb();
  const packsRes = db.prepare('DELETE FROM application_packs').run();
  const jobsRes = db.prepare('DELETE FROM jobs').run();
  const runsRes = db.prepare('DELETE FROM crawl_runs').run();
  db.prepare("UPDATE sources SET last_count = 0, updated_at = ?").run(new Date().toISOString());

  return {
    deletedJobs: Number(jobsRes.changes || 0),
    deletedPacks: Number(packsRes.changes || 0),
    deletedRuns: Number(runsRes.changes || 0),
  };
}

export function listSources(): CompanySource[] {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM sources ORDER BY ats_type ASC, name ASC').all() as Array<
    Record<string, unknown>
  >;
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    atsType: String(r.ats_type) as AtsType,
    identifier: String(r.identifier),
    url: String(r.url),
    enabled: Number(r.enabled) === 1,
    lastStatus: (r.last_status ? String(r.last_status) : 'idle') as CompanySource['lastStatus'],
    lastCount: Number(r.last_count || 0),
    lastError: r.last_error != null ? String(r.last_error) : undefined,
    updatedAt: String(r.updated_at),
  }));
}

export function upsertSource(source: Omit<CompanySource, 'lastCount' | 'updatedAt'>): CompanySource {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO sources (id, name, ats_type, identifier, url, enabled, last_status, last_count, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'idle', 0, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       ats_type = excluded.ats_type,
       identifier = excluded.identifier,
       url = excluded.url,
       enabled = excluded.enabled,
       updated_at = excluded.updated_at`,
  ).run(source.id, source.name, source.atsType, source.identifier, source.url, source.enabled ? 1 : 0, now);
  return listSources().find((s) => s.id === source.id)!;
}

export function toggleSource(id: string, enabled: boolean): CompanySource | null {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('UPDATE sources SET enabled = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, now, id);
  return listSources().find((s) => s.id === id) ?? null;
}

export function updateSourceCrawlStatus(
  id: string,
  status: 'ok' | 'warning' | 'error',
  count: number,
  error?: string,
): void {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('UPDATE sources SET last_status = ?, last_count = ?, last_error = ?, updated_at = ? WHERE id = ?').run(
    status,
    count,
    error ?? null,
    now,
    id,
  );
}

export function deleteSource(id: string): void {
  getDb().prepare('DELETE FROM sources WHERE id = ?').run(id);
}

function mapJobRow(r: Record<string, unknown>): JobPosting {
  return {
    id: String(r.id),
    dedupKey: String(r.dedup_key),
    externalId: String(r.external_id),
    source: String(r.source),
    atsType: String(r.ats_type) as AtsType,
    company: String(r.company),
    title: String(r.title),
    location: String(r.location),
    workModel: String(r.work_model) as WorkModel,
    publishedAt: String(r.published_at),
    firstSeenAt: String(r.first_seen_at),
    isExactTimestamp: Number(r.is_exact_timestamp) === 1,
    url: String(r.url),
    applyUrl: String(r.apply_url),
    applyEmail: r.apply_email != null ? String(r.apply_email) : undefined,
    description: String(r.description),
    matchScore: Number(r.match_score || 0),
    isRelevant: Number(r.is_relevant) === 1,
    hebrewSummary: String(r.hebrew_summary || ''),
    whyItFits: JSON.parse(String(r.why_it_fits_json || '[]')) as string[],
    gapsOrWatchouts: JSON.parse(String(r.gaps_json || '[]')) as string[],
    detectedSkills: JSON.parse(String(r.detected_skills_json || '[]')) as string[],
    userDecision: String(r.user_decision) as UserDecision,
    applicationStatus: String(r.application_status) as ApplicationStatus,
    applicationLog: r.application_log != null ? String(r.application_log) : undefined,
    updatedAt: String(r.updated_at),
    hasPack: Boolean(r.pack_id),
    aiScored: Number(r.ai_scored || 0) === 1,
  };
}

const ANONYMOUS_COMPANY_NAMES = new Set([
  'חסוי',
  '- חסוי -',
  'מעסיק בדרושים',
  'מעסיק ב-alljobs',
  'מעסיק ב-jobmaster',
  'מעסיק ב-jobnet',
  'מעסיק בשירות התעסוקה',
  'ארגון חברתי / ציבורי (שתיל)',
  'עמותה / ארגון בשתיל',
]);

export function normalizeCompanyTitleKey(company: string, title: string): string | null {
  const cleanCompany = company.toLowerCase().trim();
  if (!cleanCompany || ANONYMOUS_COMPANY_NAMES.has(cleanCompany)) return null;
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\u0590-\u05FF]+/g, ' ').trim();
  const c = norm(company);
  const t = norm(title);
  if (!c || !t) return null;
  return `${c}|${t}`;
}

export interface ExistingJobFingerprints {
  dedupKeys: Set<string>;
  normalizedUrls: Set<string>;
  atsExternalIds: Set<string>;
  companyTitleKeys: Set<string>;
}

export function getExistingJobFingerprints(): ExistingJobFingerprints {
  const db = getDb();
  const rows = db
    .prepare('SELECT dedup_key, ats_type, external_id, company, title, url FROM jobs')
    .all() as Array<Record<string, unknown>>;

  const dedupKeys = new Set<string>();
  const normalizedUrls = new Set<string>();
  const atsExternalIds = new Set<string>();
  const companyTitleKeys = new Set<string>();

  for (const r of rows) {
    const dk = String(r.dedup_key || '');
    if (dk) dedupKeys.add(dk);

    const url = String(r.url || '')
      .split('?')[0]
      .replace(/\/+$/, '')
      .toLowerCase();
    if (url) normalizedUrls.add(url);

    const ats = String(r.ats_type || '');
    const extId = String(r.external_id || '').trim();
    if (ats && extId && !extId.startsWith('http')) {
      atsExternalIds.add(`${ats}|${extId.toLowerCase()}`);
    }

    const ct = normalizeCompanyTitleKey(String(r.company || ''), String(r.title || ''));
    if (ct) companyTitleKeys.add(ct);
  }

  return { dedupKeys, normalizedUrls, atsExternalIds, companyTitleKeys };
}

export function getExistingDedupKeys(): Map<string, { id: string; firstSeenAt: string }> {
  const db = getDb();
  const rows = db.prepare('SELECT id, dedup_key, first_seen_at FROM jobs').all() as Array<Record<string, unknown>>;
  const map = new Map<string, { id: string; firstSeenAt: string }>();
  for (const r of rows) {
    map.set(String(r.dedup_key), { id: String(r.id), firstSeenAt: String(r.first_seen_at) });
  }
  return map;
}

export function getExistingNormalizedUrls(): Set<string> {
  return getExistingJobFingerprints().normalizedUrls;
}

export function upsertJob(job: JobPosting): JobPosting {
  const db = getDb();
  db.prepare(
    `INSERT INTO jobs (
      id, dedup_key, external_id, source, ats_type, company, title, location, work_model,
      published_at, first_seen_at, is_exact_timestamp, url, apply_url, apply_email,
      description, match_score, is_relevant, ai_scored, hebrew_summary, why_it_fits_json,
      gaps_json, detected_skills_json, user_decision, application_status, application_log, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(dedup_key) DO UPDATE SET
      published_at = excluded.published_at,
      url = excluded.url,
      apply_url = excluded.apply_url,
      apply_email = COALESCE(excluded.apply_email, jobs.apply_email),
      description = excluded.description,
      match_score = excluded.match_score,
      is_relevant = excluded.is_relevant,
      ai_scored = CASE WHEN excluded.ai_scored = 1 THEN 1 ELSE jobs.ai_scored END,
      hebrew_summary = excluded.hebrew_summary,
      why_it_fits_json = excluded.why_it_fits_json,
      gaps_json = excluded.gaps_json,
      detected_skills_json = excluded.detected_skills_json,
      work_model = excluded.work_model,
      updated_at = excluded.updated_at`,
  ).run(
    job.id,
    job.dedupKey,
    job.externalId,
    job.source,
    job.atsType,
    job.company,
    job.title,
    job.location,
    job.workModel,
    job.publishedAt,
    job.firstSeenAt,
    job.isExactTimestamp ? 1 : 0,
    job.url,
    job.applyUrl,
    job.applyEmail ?? null,
    job.description,
    job.matchScore,
    job.isRelevant ? 1 : 0,
    job.aiScored ? 1 : 0,
    job.hebrewSummary,
    JSON.stringify(job.whyItFits),
    JSON.stringify(job.gapsOrWatchouts),
    JSON.stringify(job.detectedSkills),
    job.userDecision,
    job.applicationStatus,
    job.applicationLog ?? null,
    job.updatedAt,
  );
  return getJobByDedupKey(job.dedupKey)!;
}

export function getJobByDedupKey(dedupKey: string): JobPosting | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT j.*, ap.id AS pack_id FROM jobs j
       LEFT JOIN application_packs ap ON ap.job_id = j.id
       WHERE j.dedup_key = ?`,
    )
    .get(dedupKey) as Record<string, unknown> | undefined;
  return row ? mapJobRow(row) : null;
}

export function getJobById(id: string): JobPosting | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT j.*, ap.id AS pack_id FROM jobs j
       LEFT JOIN application_packs ap ON ap.job_id = j.id
       WHERE j.id = ?`,
    )
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapJobRow(row) : null;
}

export interface ListJobsFilters {
  hours?: number;
  minScore?: number;
  decision?: UserDecision | 'all';
  atsType?: string;
  search?: string;
  onlyRelevant?: boolean;
}

export function listJobs(filters: ListJobsFilters = {}): JobPosting[] {
  const db = getDb();
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filters.hours && filters.hours > 0) {
    const cutoff = new Date(Date.now() - filters.hours * 3600 * 1000).toISOString();
    clauses.push('(j.published_at >= ? OR (j.is_exact_timestamp = 0 AND j.first_seen_at >= ?))');
    params.push(cutoff, cutoff);
  }
  if (filters.minScore !== undefined && filters.minScore > 0) {
    clauses.push('j.match_score >= ?');
    params.push(filters.minScore);
  }
  if (filters.decision && filters.decision !== 'all') {
    clauses.push('j.user_decision = ?');
    params.push(filters.decision);
  }
  if (filters.atsType && filters.atsType !== 'all') {
    clauses.push('j.ats_type = ?');
    params.push(filters.atsType);
  }
  if (filters.onlyRelevant) {
    clauses.push('j.is_relevant = 1');
  }
  if (filters.search && filters.search.trim()) {
    const term = `%${filters.search.trim().toLowerCase()}%`;
    clauses.push('(LOWER(j.title) LIKE ? OR LOWER(j.company) LIKE ? OR LOWER(j.location) LIKE ? OR LOWER(j.hebrew_summary) LIKE ?)');
    params.push(term, term, term, term);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT j.*, ap.id AS pack_id FROM jobs j
       LEFT JOIN application_packs ap ON ap.job_id = j.id
       ${where}
       ORDER BY j.match_score DESC, j.published_at DESC
       LIMIT 400`,
    )
    .all(...params) as Array<Record<string, unknown>>;

  return rows.map(mapJobRow);
}

export function updateJobDecision(id: string, decision: UserDecision): JobPosting | null {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('UPDATE jobs SET user_decision = ?, updated_at = ? WHERE id = ?').run(decision, now, id);
  return getJobById(id);
}

export function updateJobApplicationState(
  id: string,
  status: ApplicationStatus,
  log?: string,
): JobPosting | null {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    'UPDATE jobs SET application_status = ?, application_log = COALESCE(?, application_log), updated_at = ? WHERE id = ?',
  ).run(status, log ?? null, now, id);
  return getJobById(id);
}

export function saveApplicationPack(pack: ApplicationPack): ApplicationPack {
  const db = getDb();
  db.prepare(
    `INSERT INTO application_packs (
      id, job_id, tailored_cv_html, tailored_cv_pdf_path, cover_letter, cover_letter_lang,
      screening_answers_json, method_used, screenshot_path, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(job_id) DO UPDATE SET
      tailored_cv_html = excluded.tailored_cv_html,
      tailored_cv_pdf_path = excluded.tailored_cv_pdf_path,
      cover_letter = excluded.cover_letter,
      cover_letter_lang = excluded.cover_letter_lang,
      screening_answers_json = excluded.screening_answers_json,
      method_used = excluded.method_used,
      screenshot_path = COALESCE(excluded.screenshot_path, application_packs.screenshot_path),
      created_at = excluded.created_at`,
  ).run(
    pack.id,
    pack.jobId,
    pack.tailoredCvHtml,
    pack.tailoredCvPdfPath ?? null,
    pack.coverLetter,
    pack.coverLetterLang,
    JSON.stringify(pack.screeningAnswers),
    pack.methodUsed,
    pack.screenshotPath ?? null,
    pack.createdAt,
  );
  return getApplicationPackByJobId(pack.jobId)!;
}

export function getApplicationPackByJobId(jobId: string): ApplicationPack | null {
  const db = getDb();
  const r = db.prepare('SELECT * FROM application_packs WHERE job_id = ?').get(jobId) as
    | Record<string, unknown>
    | undefined;
  if (!r) return null;
  return {
    id: String(r.id),
    jobId: String(r.job_id),
    tailoredCvHtml: String(r.tailored_cv_html),
    tailoredCvPdfPath: r.tailored_cv_pdf_path != null ? String(r.tailored_cv_pdf_path) : undefined,
    coverLetter: String(r.cover_letter),
    coverLetterLang: String(r.cover_letter_lang) as 'he' | 'en',
    screeningAnswers: JSON.parse(String(r.screening_answers_json || '[]')) as ScreeningAnswer[],
    methodUsed: String(r.method_used || ''),
    screenshotPath: r.screenshot_path != null ? String(r.screenshot_path) : undefined,
    createdAt: String(r.created_at),
  };
}

export function updatePackScreenshot(jobId: string, screenshotPath: string): void {
  getDb().prepare('UPDATE application_packs SET screenshot_path = ? WHERE job_id = ?').run(screenshotPath, jobId);
}

export function createCrawlRun(run: CrawlRun): void {
  getDb()
    .prepare(
      `INSERT INTO crawl_runs (id, started_at, finished_at, status, total_fetched, within_24h_count, matched_count, source_stats_json, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      run.id,
      run.startedAt,
      run.finishedAt ?? null,
      run.status,
      run.totalFetched,
      run.within24hCount,
      run.matchedCount,
      JSON.stringify(run.sourceStats),
      run.error ?? null,
    );
}

export function finishCrawlRun(run: CrawlRun): void {
  getDb()
    .prepare(
      `UPDATE crawl_runs SET finished_at = ?, status = ?, total_fetched = ?, within_24h_count = ?, matched_count = ?, source_stats_json = ?, error = ?
       WHERE id = ?`,
    )
    .run(
      run.finishedAt ?? new Date().toISOString(),
      run.status,
      run.totalFetched,
      run.within24hCount,
      run.matchedCount,
      JSON.stringify(run.sourceStats),
      run.error ?? null,
      run.id,
    );
}

export function listCrawlRuns(limit = 15): CrawlRun[] {
  const rows = getDb()
    .prepare('SELECT * FROM crawl_runs ORDER BY started_at DESC LIMIT ?')
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    startedAt: String(r.started_at),
    finishedAt: r.finished_at != null ? String(r.finished_at) : undefined,
    status: String(r.status) as CrawlRun['status'],
    totalFetched: Number(r.total_fetched || 0),
    within24hCount: Number(r.within_24h_count || 0),
    matchedCount: Number(r.matched_count || 0),
    sourceStats: JSON.parse(String(r.source_stats_json || '[]')) as CrawlSourceStat[],
    error: r.error != null ? String(r.error) : undefined,
  }));
}
