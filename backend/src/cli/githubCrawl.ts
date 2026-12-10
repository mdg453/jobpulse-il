import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { v4 as uuidv4 } from 'uuid';
import type { CompanySource, CrawlRun, CrawlSourceStat } from '../../../shared/types.js';
import { crawlWithAutoRepair } from '../crawlers/adapters.js';
import { DEFAULT_ISRAELI_SOURCES } from '../crawlers/israeliCompanies.js';
import { normalizeDedupKey, type AdapterContext, type RawJob } from '../crawlers/types.js';

export interface SnapshotJob {
  id: string;
  dedupKey: string;
  externalId: string;
  source: string;
  atsType: RawJob['atsType'];
  company: string;
  title: string;
  location: string;
  workModel: RawJob['workModel'];
  publishedAt: string;
  firstSeenAt: string;
  isExactTimestamp: boolean;
  url: string;
  applyUrl: string;
  applyEmail?: string;
  description: string;
}

export interface JobsSnapshot {
  generatedAt: string;
  freshnessHours: number;
  run: CrawlRun;
  sources: CompanySource[];
  jobs: SnapshotJob[];
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function runWithConcurrency<T>(tasks: Array<() => Promise<T>>, concurrency = 12): Promise<T[]> {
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

const BROWSER_HEAVY_ATS = new Set<CompanySource['atsType']>([
  'drushim',
  'alljobs',
  'jobmaster',
  'shatil',
  'jobnet',
  'gov_il',
  'linkedin',
  'custom_url',
  'microsoft_careers',
  'auto',
]);

function getSourceTimeoutMs(atsType: CompanySource['atsType']): number {
  if (['drushim', 'alljobs', 'jobmaster', 'shatil', 'jobnet', 'gov_il', 'linkedin'].includes(atsType)) {
    return 90_000;
  }
  if (atsType === 'workday') {
    return 60_000;
  }
  if (['custom_url', 'microsoft_careers', 'auto'].includes(atsType)) {
    return 45_000;
  }
  return 25_000;
}

async function crawlSource(source: CompanySource, freshnessHours: number): Promise<{
  stat: CrawlSourceStat;
  jobs: RawJob[];
}> {
  const ctx: AdapterContext = {
    source,
    freshnessHours,
    includeRemoteGlobal: true,
    searchKeywords: [
      'Software Engineer',
      'Full Stack',
      'Product Manager',
      'Data',
      'HR',
      'Recruiter',
      'Psychology',
      'Research',
      'Biology',
      'Marketing',
      'Finance',
      'משאבי אנוש',
      'פסיכולוגיה',
      'גיוס',
      'מחקר',
      'מעבדה',
      'ביולוגיה',
      'שיווק',
      'חינוך',
      'טיפול',
    ],
  };

  try {
    const timeoutMs = getSourceTimeoutMs(source.atsType);
    const outcome = await withTimeout(
      crawlWithAutoRepair(ctx),
      timeoutMs,
      `Timeout (${Math.round(timeoutMs / 1000)}s)`,
    );
    const res = outcome.result;
    if (outcome.repaired) {
      // Persist the discovered board on the in-memory source so the snapshot carries it to the next hourly run
      source.atsType = outcome.repaired.atsType;
      source.identifier = outcome.repaired.identifier;
      source.url = outcome.repaired.url;
      console.log(`[GitHubCrawl] Auto-repaired ${source.name} -> ${source.atsType}/${source.identifier}`);
    }

    return {
      stat: {
        sourceId: source.id,
        name: source.name,
        atsType: source.atsType,
        fetched: res.total,
        within24h: res.jobs.length,
        matched: res.jobs.length,
        status: 'ok',
      },
      jobs: res.jobs,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isSoft =
      msg.includes('הגביל') || msg.includes('התחברות') || msg.includes('429') || msg.includes('לא נמצא לוח');
    return {
      stat: {
        sourceId: source.id,
        name: source.name,
        atsType: source.atsType,
        fetched: 0,
        within24h: 0,
        matched: 0,
        status: isSoft ? 'warning' : 'error',
        error: msg,
      },
      jobs: [],
    };
  }
}

async function main() {
  const startedAt = new Date().toISOString();
  const freshnessHours = Number(process.env.FRESHNESS_HOURS || 168);
  const nowIso = startedAt;

  const sources: CompanySource[] = DEFAULT_ISRAELI_SOURCES.map((s) => ({
    ...s,
    lastStatus: 'idle',
    lastCount: 0,
    updatedAt: nowIso,
  }));

  // Reuse ATS boards auto-discovered in the previous hourly run (read back from the deployed snapshot)
  const prevUrl = process.env.PREVIOUS_SNAPSHOT_URL;
  if (prevUrl) {
    try {
      const res = await fetch(prevUrl, { signal: AbortSignal.timeout(10000) });
      if (res.ok) {
        const prev = (await res.json()) as { sources?: CompanySource[] };
        const prevById = new Map((prev.sources || []).map((p) => [p.id, p]));
        let reused = 0;
        for (const s of sources) {
          const p = prevById.get(s.id);
          if (p && p.lastStatus === 'ok' && (p.atsType !== s.atsType || p.identifier !== s.identifier)) {
            s.atsType = p.atsType;
            s.identifier = p.identifier;
            s.url = p.url;
            reused++;
          }
        }
        console.log(`[GitHubCrawl] Reused ${reused} auto-discovered ATS boards from previous snapshot.`);
      }
    } catch {
      console.log('[GitHubCrawl] No previous snapshot available (first run).');
    }
  }

  console.log(`[GitHubCrawl] Scanning ${sources.length} Israeli & remote sources (window=${freshnessHours}h)...`);

  type CrawlOutcome = Awaited<ReturnType<typeof crawlSource>>;
  const outcomes: CrawlOutcome[] = new Array(sources.length);
  const browserTasks: Array<() => Promise<void>> = [];
  const workdayItems: Array<{ shard: string; task: () => Promise<void> }> = [];
  const apiTasks: Array<() => Promise<void>> = [];

  sources.forEach((src, index) => {
    const task = async () => {
      outcomes[index] = await crawlSource(src, freshnessHours);
    };
    if (BROWSER_HEAVY_ATS.has(src.atsType)) {
      browserTasks.push(task);
    } else if (src.atsType === 'workday') {
      const shardMatch = src.identifier.match(/\.(wd\d+)\./i);
      workdayItems.push({ shard: shardMatch ? shardMatch[1].toLowerCase() : src.id, task });
    } else {
      apiTasks.push(task);
    }
  });

  // Interleave Workday tenants across different shards (wd1/wd3/wd5/wd12) to minimize rate limits
  const byShard = new Map<string, Array<() => Promise<void>>>();
  for (const item of workdayItems) {
    const arr = byShard.get(item.shard) || [];
    arr.push(item.task);
    byShard.set(item.shard, arr);
  }
  const workdayTasks: Array<() => Promise<void>> = [];
  let remaining = true;
  while (remaining) {
    remaining = false;
    for (const arr of byShard.values()) {
      const nextTask = arr.shift();
      if (nextTask) {
        workdayTasks.push(nextTask);
        remaining = true;
      }
    }
  }

  await Promise.all([
    runWithConcurrency(apiTasks, 10),
    runWithConcurrency(browserTasks, 3),
    runWithConcurrency(workdayTasks, 2),
  ]);

  const seen = new Set<string>();
  const collected: SnapshotJob[] = [];
  const sourceStats: CrawlSourceStat[] = [];
  let totalFetched = 0;

  outcomes.forEach((o, i) => {
    totalFetched += o.stat.fetched;
    sourceStats.push(o.stat);
    sources[i].lastStatus = o.stat.status;
    sources[i].lastCount = o.stat.within24h;
    sources[i].lastError = o.stat.error;
    sources[i].updatedAt = new Date().toISOString();

    for (const raw of o.jobs) {
      const dedupKey = normalizeDedupKey(raw.company, raw.title, raw.url);
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      collected.push({
        id: uuidv4(),
        dedupKey,
        externalId: raw.externalId,
        source: raw.source,
        atsType: raw.atsType,
        company: raw.company,
        title: raw.title,
        location: raw.location,
        workModel: raw.workModel,
        publishedAt: raw.publishedAt,
        firstSeenAt: nowIso,
        isExactTimestamp: raw.isExactTimestamp,
        url: raw.url,
        applyUrl: raw.applyUrl,
        applyEmail: raw.applyEmail,
        description: raw.description.slice(0, 2800),
      });
    }
  });

  collected.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  const capped = collected.slice(0, 2500);
  const finishedAt = new Date().toISOString();

  const snapshot: JobsSnapshot = {
    generatedAt: finishedAt,
    freshnessHours,
    run: {
      id: uuidv4(),
      startedAt,
      finishedAt,
      status: 'completed',
      totalFetched,
      within24hCount: capped.length,
      matchedCount: capped.length,
      sourceStats,
    },
    sources,
    jobs: capped,
  };

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const outPath = path.resolve(__dirname, '../../../frontend/public/data/jobs-snapshot.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 2), 'utf-8');

  console.log(
    `[GitHubCrawl] Done! Fetched=${totalFetched}, Fresh(${freshnessHours}h)=${capped.length}. Wrote ${outPath}`,
  );
  process.exit(0);
}

main().catch((err) => {
  console.error('[GitHubCrawl] Unexpected error:', err);
  process.exit(0); // Never break workflow build if external boards are unreachable
});
