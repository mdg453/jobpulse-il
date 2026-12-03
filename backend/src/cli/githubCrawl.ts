import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { v4 as uuidv4 } from 'uuid';
import type { CompanySource, CrawlRun, CrawlSourceStat } from '../../../shared/types.js';
import { crawlAshby } from '../crawlers/ashby.js';
import { crawlComeet } from '../crawlers/comeet.js';
import { crawlGreenhouse } from '../crawlers/greenhouse.js';
import { crawlCustomCareerUrl, crawlDrushim, crawlRemotive, crawlSecretTelAviv } from '../crawlers/israeliBoards.js';
import { DEFAULT_ISRAELI_SOURCES } from '../crawlers/israeliCompanies.js';
import { crawlLever } from '../crawlers/lever.js';
import { crawlLinkedInPublic } from '../crawlers/linkedinPublic.js';
import { normalizeDedupKey, type AdapterContext, type RawJob } from '../crawlers/types.js';
import { crawlWorkable } from '../crawlers/workable.js';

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
  run: CrawlRun;
  sources: CompanySource[];
  jobs: SnapshotJob[];
}

async function runWithConcurrency<T>(tasks: Array<() => Promise<T>>, concurrency = 8): Promise<T[]> {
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

async function crawlSource(source: CompanySource, freshnessHours: number): Promise<{
  stat: CrawlSourceStat;
  jobs: RawJob[];
}> {
  const ctx: AdapterContext = {
    source,
    freshnessHours,
    includeRemoteGlobal: true,
    searchKeywords: ['Software Engineer', 'Full Stack', 'Backend', 'Product Manager', 'DevOps', 'Data'],
  };

  try {
    let res: { total: number; jobs: RawJob[] };
    switch (source.atsType) {
      case 'greenhouse':
        res = await crawlGreenhouse(ctx);
        break;
      case 'lever':
        res = await crawlLever(ctx);
        break;
      case 'ashby':
        res = await crawlAshby(ctx);
        break;
      case 'workable':
        res = await crawlWorkable(ctx);
        break;
      case 'comeet':
        res = await crawlComeet(ctx);
        break;
      case 'linkedin':
        res = await crawlLinkedInPublic(ctx);
        break;
      case 'drushim':
        res = await crawlDrushim(ctx);
        break;
      case 'secret_tel_aviv':
        res = await crawlSecretTelAviv(ctx);
        break;
      case 'remotive':
        res = await crawlRemotive(ctx);
        break;
      case 'custom_url':
        res = await crawlCustomCareerUrl(ctx);
        break;
      default:
        res = { total: 0, jobs: [] };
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
    const isSoft = msg.includes('הגביל') || msg.includes('התחברות') || msg.includes('429');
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
  const freshnessHours = Number(process.env.FRESHNESS_HOURS || 48);
  const nowIso = startedAt;

  const sources: CompanySource[] = DEFAULT_ISRAELI_SOURCES.map((s) => ({
    ...s,
    lastStatus: 'idle',
    lastCount: 0,
    updatedAt: nowIso,
  }));

  console.log(`[GitHubCrawl] Scanning ${sources.length} Israeli & remote sources (window=${freshnessHours}h)...`);

  const outcomes = await runWithConcurrency(
    sources.map((src) => () => crawlSource(src, freshnessHours)),
    8,
  );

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
  const capped = collected.slice(0, 500);
  const finishedAt = new Date().toISOString();

  const snapshot: JobsSnapshot = {
    generatedAt: finishedAt,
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
}

main().catch((err) => {
  console.error('[GitHubCrawl] Unexpected error:', err);
  process.exitCode = 0; // Never break workflow build if external boards are unreachable
});
