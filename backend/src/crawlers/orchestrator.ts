import { v4 as uuidv4 } from 'uuid';
import {
  createCrawlRun,
  finishCrawlRun,
  getExistingDedupKeys,
  getExistingNormalizedUrls,
  getProfile,
  getSettings,
  listSources,
  toggleSource,
  updateSourceCrawlStatus,
  upsertJob,
  upsertSource,
} from '../db/database.js';
import { ensureBilingualSearchTerms, scoreAndSummarizeJobsBatch } from '../services/geminiService.js';
import { sseBus } from '../services/sseBus.js';
import type { CandidateProfile, CompanySource, CrawlRun, CrawlSourceStat, JobPosting } from '../../../shared/types.js';
import { crawlWithAutoRepair, RESOLVABLE_ATS } from './adapters.js';
import { resolveAtsForCompany } from './atsResolver.js';
import { isExplicitlyForeignJob, isExplicitlyStaleCardText, normalizeDedupKey, type AdapterContext, type RawJob } from './types.js';

let activeCrawl = false;
let crawlEpoch = 0;
let restartQueued = false;

export function isCrawlRunning(): boolean {
  return activeCrawl;
}

export function bumpCrawlEpochAndQueueRestart(): void {
  crawlEpoch += 1;
  if (activeCrawl) {
    restartQueued = true;
  }
}

async function runWithConcurrency<T>(tasks: Array<() => Promise<T>>, concurrency = 6): Promise<T[]> {
  const results: T[] = [];
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (idx < tasks.length) {
      const current = idx++;
      results[current] = await tasks[current]();
    }
  });
  await Promise.all(workers);
  return results;
}

const PREFILTER_STOP_WORDS = new Set([
  'of', 'in', 'and', 'for', 'the', 'with', 'to', 'at', 'or', 'by', 'on', 'as', 'is', 'an',
  'של', 'על', 'עם', 'את', 'או', 'בענף', 'תואר', 'שני', 'ראשון', 'ברמה', 'גבוהה', 'שפה',
  'office', 'microsoft', 'level', 'entry', 'specialist', 'junior', 'senior',
]);

const GENERIC_CTA_TITLES = new Set([
  'apply',
  'apply now',
  'learn more',
  'read more',
  'see all jobs',
  'view all',
  'croatian',
  'english',
  'hebrew',
  'french',
  'german',
  'spanish',
  'italian',
  'portuguese',
  'russian',
  'arabic',
]);

function shortenSearchPhrase(raw: string): string {
  const firstClause = raw.split(/[/|\-–—,;(]/)[0]?.trim() || raw.trim();
  const words = firstClause
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !PREFILTER_STOP_WORDS.has(w.toLowerCase()));
  if (words.length === 0) return '';
  return words.slice(0, 3).join(' ');
}

export function deriveSearchKeywords(profile: CandidateProfile | null): string[] {
  if (!profile) return ['Software Engineer'];

  const enPool: string[] = [];
  const hePool: string[] = [];
  const seen = new Set<string>();

  const pushTerm = (term: string, forceShorten = false) => {
    const clean = (forceShorten ? shortenSearchPhrase(term) : term).trim();
    if (!clean || clean.length < 2) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    if (/[\u0590-\u05FF]/.test(clean)) hePool.push(clean);
    else enPool.push(clean);
  };

  for (const q of profile.preferences.searchQueriesEn || []) pushTerm(q);
  for (const q of profile.preferences.searchQueriesHe || []) pushTerm(q);

  for (const role of profile.preferences.targetRoles || []) {
    const wordCount = role.trim().split(/\s+/).length;
    if (wordCount <= 4) pushTerm(role);
    else pushTerm(role, true);
  }

  if (profile.currentTitle) {
    pushTerm(profile.currentTitle, true);
  }

  for (const skill of (profile.skills || []).slice(0, 6)) {
    if (enPool.length + hePool.length >= 10) break;
    if (!PREFILTER_STOP_WORDS.has(skill.toLowerCase().trim())) {
      pushTerm(skill, true);
    }
  }

  // Interleave English and Hebrew queries so both global/LinkedIn and local Israeli boards get coverage
  const combined: string[] = [];
  const maxLen = Math.max(enPool.length, hePool.length);
  for (let i = 0; i < maxLen && combined.length < 10; i++) {
    if (i < enPool.length && combined.length < 10) combined.push(enPool[i]);
    if (i < hePool.length && combined.length < 10) combined.push(hePool[i]);
  }

  if (combined.length > 0) return combined;
  if (profile.currentTitle.trim()) return [profile.currentTitle.trim()];
  if (profile.skills[0]?.trim()) return [profile.skills[0].trim()];
  return [''];
}

const QUERY_SEARCHED_BOARDS = new Set(['linkedin', 'drushim', 'alljobs', 'jobmaster', 'jobnet']);
const ISRAELI_BOARDS = new Set(['linkedin', 'drushim', 'alljobs', 'jobmaster', 'shatil', 'jobnet', 'gov_il', 'secret_tel_aviv']);

export function preFilterByProfile(raw: RawJob, profile: CandidateProfile | null): boolean {
  if (GENERIC_CTA_TITLES.has(raw.title.toLowerCase().trim())) return false;
  if (isExplicitlyForeignJob(raw.title) || isExplicitlyForeignJob(raw.location)) return false;
  if (isExplicitlyStaleCardText(raw.title, 2)) return false;
  if (!profile) return true;

  const blocked = profile.preferences.blockedCompanies.map((c) => c.toLowerCase().trim()).filter(Boolean);
  if (blocked.some((b) => raw.company.toLowerCase().includes(b))) return false;

  // Query-searched Israeli/LinkedIn boards were already queried using the candidate's derived search keywords
  if (QUERY_SEARCHED_BOARDS.has(raw.atsType)) {
    return true;
  }

  const rawPhrases = [
    ...(profile.preferences.matchKeywords || []),
    ...(profile.preferences.searchQueriesEn || []),
    ...(profile.preferences.searchQueriesHe || []),
    ...(profile.preferences.targetRoles || []),
    profile.currentTitle,
    ...profile.skills.slice(0, 15),
  ];

  const roleKeywords = Array.from(
    new Set(
      rawPhrases
        .join(' ')
        .toLowerCase()
        .split(/[\s,;/|()]+/)
        .map((w) => w.trim())
        .filter((w) => w.length >= 2 && !PREFILTER_STOP_WORDS.has(w)),
    ),
  );

  if (roleKeywords.length === 0) return true;
  const hay = `${raw.title} ${raw.description.slice(0, 1800)}`.toLowerCase();
  return roleKeywords.some((kw) => hay.includes(kw));
}

/** After a repair, disable this source if another enabled source already points to the same board. */
function disableIfDuplicate(id: string, atsType: string, identifier: string): boolean {
  const dup = listSources().find(
    (s) => s.id !== id && s.enabled && s.atsType === atsType && s.identifier.toLowerCase() === identifier.toLowerCase(),
  );
  if (dup) {
    toggleSource(id, false);
    updateSourceCrawlStatus(id, 'ok', 0, `כפילות של "${dup.name}" — הושבת אוטומטית`);
    return true;
  }
  return false;
}

async function crawlSingleSource(source: CompanySource, ctx: AdapterContext): Promise<{
  stat: CrawlSourceStat;
  jobs: RawJob[];
}> {
  try {
    const outcome = await crawlWithAutoRepair(ctx);
    const res = outcome.result;

    if (outcome.repaired) {
      upsertSource({
        id: source.id,
        name: source.name,
        atsType: outcome.repaired.atsType,
        identifier: outcome.repaired.identifier,
        url: outcome.repaired.url,
        enabled: source.enabled,
      });
      console.log(
        `[Crawler] Auto-repaired ${source.name}: ${source.atsType}/${source.identifier} -> ${outcome.repaired.atsType}/${outcome.repaired.identifier}`,
      );
      if (disableIfDuplicate(source.id, outcome.repaired.atsType, outcome.repaired.identifier)) {
        return {
          stat: {
            sourceId: source.id,
            name: source.name,
            atsType: outcome.repaired.atsType,
            fetched: 0,
            within24h: 0,
            matched: 0,
            status: 'ok',
          },
          jobs: [],
        };
      }
    }

    updateSourceCrawlStatus(
      source.id,
      'ok',
      res.jobs.length,
      outcome.repaired ? `זוהה ותוקן אוטומטית: ${outcome.repaired.atsType}/${outcome.repaired.identifier}` : undefined,
    );
    return {
      stat: {
        sourceId: source.id,
        name: source.name,
        atsType: outcome.source.atsType,
        fetched: res.total,
        within24h: res.jobs.length,
        matched: 0,
        status: 'ok',
      },
      jobs: res.jobs,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isSoftLimit =
      msg.includes('הגביל') || msg.includes('התחברות') || msg.includes('429') || msg.includes('לא נמצא לוח');
    updateSourceCrawlStatus(source.id, isSoftLimit ? 'warning' : 'error', 0, msg);
    return {
      stat: {
        sourceId: source.id,
        name: source.name,
        atsType: source.atsType,
        fetched: 0,
        within24h: 0,
        matched: 0,
        status: isSoftLimit ? 'warning' : 'error',
        error: msg,
      },
      jobs: [],
    };
  }
}

export async function resolveBrokenSources(): Promise<
  Array<{ id: string; name: string; status: 'repaired' | 'not_found'; detail: string }>
> {
  const broken = listSources().filter(
    (s) => RESOLVABLE_ATS.has(s.atsType) && (s.lastStatus === 'error' || s.lastStatus === 'warning' || s.atsType === 'auto'),
  );
  const results: Array<{ id: string; name: string; status: 'repaired' | 'not_found'; detail: string }> = [];

  // Disable existing duplicates (two seeds that were repaired to the same board)
  const seenBoards = new Set<string>();
  for (const s of listSources()) {
    if (!s.enabled || s.atsType === 'auto') continue;
    const key = `${s.atsType}|${s.identifier.toLowerCase()}`;
    if (seenBoards.has(key)) disableIfDuplicate(s.id, s.atsType, s.identifier);
    else seenBoards.add(key);
  }

  await runWithConcurrency(
    broken.map((s) => async () => {
      const resolved = await resolveAtsForCompany(s.name, s.identifier);
      if (resolved) {
        upsertSource({
          id: s.id,
          name: s.name,
          atsType: resolved.atsType,
          identifier: resolved.identifier,
          url: resolved.url,
          enabled: s.enabled,
        });
        updateSourceCrawlStatus(s.id, 'ok', 0, `זוהה ותוקן אוטומטית: ${resolved.atsType}/${resolved.identifier}`);
        disableIfDuplicate(s.id, resolved.atsType, resolved.identifier);
        results.push({ id: s.id, name: s.name, status: 'repaired', detail: `${resolved.atsType}/${resolved.identifier}` });
      } else {
        updateSourceCrawlStatus(
          s.id,
          'warning',
          0,
          'לא נמצא לוח משרות נגיש אוטומטית (ייתכן שהאתר חוסם סריקה אוטומטית).',
        );
        results.push({ id: s.id, name: s.name, status: 'not_found', detail: 'no accessible careers page' });
      }
    }),
    4,
  );
  return results;
}

export async function runLiveCrawl(overrideFreshnessHours?: number): Promise<CrawlRun> {
  if (activeCrawl) {
    throw new Error('סריקה כבר רצה כרגע ברקע');
  }

  activeCrawl = true;
  const myEpoch = crawlEpoch;
  const runId = uuidv4();
  const startedAt = new Date().toISOString();
  const run: CrawlRun = {
    id: runId,
    startedAt,
    status: 'running',
    totalFetched: 0,
    within24hCount: 0,
    matchedCount: 0,
    sourceStats: [],
  };
  createCrawlRun(run);
  sseBus.emit('crawl_started', { runId, startedAt });

  try {
    const settings = getSettings();
    const freshnessHours = Math.max(1, Math.min(168, overrideFreshnessHours || settings.freshnessHours || 24));
    const rawProfile = getProfile();
    const profile = rawProfile ? await ensureBilingualSearchTerms(rawProfile) : null;
    const enabledSources = listSources().filter((s) => s.enabled);
    const searchKeywords = deriveSearchKeywords(profile);
    const existingMap = getExistingDedupKeys();
    const existingUrls = getExistingNormalizedUrls();

    let completedCount = 0;
    const tasks = enabledSources.map((source) => async () => {
      if (crawlEpoch !== myEpoch) {
        return {
          stat: {
            sourceId: source.id,
            name: source.name,
            atsType: source.atsType,
            fetched: 0,
            within24h: 0,
            matched: 0,
            status: 'ok' as const,
          },
          jobs: [],
        };
      }
      const ctx: AdapterContext = {
        source,
        freshnessHours,
        includeRemoteGlobal: settings.includeRemoteGlobal,
        searchKeywords,
      };
      const outcome = await crawlSingleSource(source, ctx);
      completedCount++;
      if (crawlEpoch === myEpoch) {
        sseBus.emit('crawl_progress', {
          runId,
          completed: completedCount,
          total: enabledSources.length,
          sourceName: source.name,
          found24h: outcome.jobs.length,
        });
      }
      return outcome;
    });

    const outcomes = await runWithConcurrency(tasks, 6);
    if (crawlEpoch !== myEpoch) {
      run.status = 'completed';
      run.finishedAt = new Date().toISOString();
      return run;
    }

    const allFreshJobs: RawJob[] = [];
    for (const o of outcomes) {
      run.totalFetched += o.stat.fetched;
      run.within24hCount += o.stat.within24h;
      run.sourceStats.push(o.stat);
      allFreshJobs.push(...o.jobs);
    }

    // Deduplicate across sources & against existing DB
    const dedupedNew: Array<{ raw: RawJob; dedupKey: string }> = [];
    const batchSeen = new Set<string>();
    const batchSeenUrls = new Set<string>();

    for (const raw of allFreshJobs) {
      const key = normalizeDedupKey(raw.company, raw.title, raw.url);
      const normUrl = raw.url.split('?')[0].replace(/\/+$/, '').toLowerCase();
      if (batchSeen.has(key) || existingMap.has(key)) continue;
      if (normUrl && (batchSeenUrls.has(normUrl) || existingUrls.has(normUrl))) continue;
      batchSeen.add(key);
      if (normUrl) batchSeenUrls.add(normUrl);
      if (!preFilterByProfile(raw, profile)) continue;
      dedupedNew.push({ raw, dedupKey: key });
    }

    // Prioritize candidates by profile keyword hits & Israeli job boards before capping for Gemini scoring
    const priorityTerms = Array.from(
      new Set(
        [
          ...(profile?.preferences.matchKeywords || []),
          ...(profile?.preferences.searchQueriesHe || []),
          ...(profile?.preferences.searchQueriesEn || []),
          ...(profile?.preferences.targetRoles || []),
          profile?.currentTitle || '',
        ]
          .join(' ')
          .toLowerCase()
          .split(/[\s,;/|()]+/)
          .filter((w) => w.length >= 2 && !PREFILTER_STOP_WORDS.has(w)),
      ),
    );

    const rankedCandidates = [...dedupedNew].sort((a, b) => {
      const scoreItem = (item: { raw: RawJob }) => {
        let s = ISRAELI_BOARDS.has(item.raw.atsType) ? 6 : 0;
        const hay = `${item.raw.title} ${item.raw.description.slice(0, 1200)}`.toLowerCase();
        for (const t of priorityTerms) {
          if (hay.includes(t)) s += item.raw.title.toLowerCase().includes(t) ? 3 : 1;
        }
        return s;
      };
      return scoreItem(b) - scoreItem(a);
    });

    // Score & summarize in batches of 8 via Gemini (or deterministic fallback)
    const nowIso = new Date().toISOString();
    const candidatesToScore = rankedCandidates.slice(0, 180);

    for (let i = 0; i < candidatesToScore.length; i += 8) {
      if (crawlEpoch !== myEpoch) break;
      const slice = candidatesToScore.slice(i, i + 8);
      const scored = profile
        ? await scoreAndSummarizeJobsBatch(
            profile,
            slice.map((item, idx) => ({
              tempId: String(idx),
              company: item.raw.company,
              title: item.raw.title,
              location: item.raw.location,
              description: item.raw.description,
            })),
          )
        : slice.map((item, idx) => ({
            tempId: String(idx),
            matchScore: 60,
            isRelevant: true,
            hebrewSummary: `משרה חדשה ב-${item.raw.company}: ${item.raw.title} (${item.raw.location}). העלה קורות חיים לניתוח התאמה אישי.`,
            whyItFits: ['פורסמה ב-24 השעות האחרונות'],
            gapsOrWatchouts: ['טרם הועלו קורות חיים לדירוג מדויק'],
            detectedSkills: [],
            workModel: item.raw.workModel,
          }));

      if (crawlEpoch !== myEpoch) break;

      slice.forEach((item, idx) => {
        const s = scored[idx];
        const job: JobPosting = {
          id: uuidv4(),
          dedupKey: item.dedupKey,
          externalId: item.raw.externalId,
          source: item.raw.source,
          atsType: item.raw.atsType,
          company: item.raw.company,
          title: item.raw.title,
          location: item.raw.location,
          workModel: s.workModel !== 'unknown' ? s.workModel : item.raw.workModel,
          publishedAt: item.raw.publishedAt,
          firstSeenAt: nowIso,
          isExactTimestamp: item.raw.isExactTimestamp,
          url: item.raw.url,
          applyUrl: item.raw.applyUrl,
          applyEmail: item.raw.applyEmail,
          description: item.raw.description,
          matchScore: s.matchScore,
          isRelevant: s.isRelevant && s.matchScore >= settings.minMatchScore,
          hebrewSummary: s.hebrewSummary,
          whyItFits: s.whyItFits,
          gapsOrWatchouts: s.gapsOrWatchouts,
          detectedSkills: s.detectedSkills,
          userDecision: 'pending',
          applicationStatus: 'none',
          updatedAt: nowIso,
        };
        const saved = upsertJob(job);
        if (saved.isRelevant) {
          run.matchedCount++;
          sseBus.emit('job_discovered', { job: saved });
        }
      });
    }

    if (crawlEpoch !== myEpoch) {
      run.status = 'completed';
      run.finishedAt = new Date().toISOString();
      return run;
    }

    run.status = 'completed';
    run.finishedAt = new Date().toISOString();
    finishCrawlRun(run);
    sseBus.emit('crawl_finished', { run });
    return run;
  } catch (err) {
    run.status = 'failed';
    run.error = err instanceof Error ? err.message : String(err);
    run.finishedAt = new Date().toISOString();
    if (crawlEpoch === myEpoch) {
      finishCrawlRun(run);
      sseBus.emit('crawl_finished', { run });
    }
    throw err;
  } finally {
    activeCrawl = false;
    if (restartQueued) {
      restartQueued = false;
      void runLiveCrawl().catch((err) => {
        console.error('[Crawler] Queued restart after CV replacement failed:', err);
      });
    }
  }
}
