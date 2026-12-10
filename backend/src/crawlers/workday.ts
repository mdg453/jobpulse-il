import { crawlCareerPageWithPlaywright } from './careerSitePlaywright.js';
import {
  fetchWithTimeout,
  inferWorkModel,
  isWithinFreshnessWindow,
  matchesIsraelOrRemote,
  type AdapterContext,
  type RawJob,
} from './types.js';

export interface EightfoldPosition {
  id?: string | number;
  name?: string;
  location?: string;
  locations?: string[];
  t_create?: number;
  t_update?: number;
  canonicalPositionUrl?: string;
  department?: string;
  work_location_option?: string;
}

export function parseEightfoldPositions(
  positions: EightfoldPosition[],
  companyName: string,
  portalOrigin: string,
  freshnessHours: number,
  includeRemoteGlobal: boolean,
): RawJob[] {
  const jobs: RawJob[] = [];
  for (const p of positions) {
    const title = (p.name || '').trim();
    if (!title || p.id === undefined) continue;
    const tsSec = p.t_update || p.t_create;
    if (!tsSec || !Number.isFinite(tsSec)) continue;
    const publishedAt = new Date(tsSec * 1000).toISOString();
    if (!isWithinFreshnessWindow(publishedAt, freshnessHours)) continue;

    const locStr = [p.location, ...(p.locations || [])].filter(Boolean).join(', ') || 'Israel';
    if (!matchesIsraelOrRemote(locStr, p.department || '', includeRemoteGlobal)) continue;

    const rawUrl = (p.canonicalPositionUrl || '').trim();
    const url = rawUrl
      ? rawUrl.startsWith('http')
        ? rawUrl
        : `${portalOrigin}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`
      : `${portalOrigin}/careers?pid=${encodeURIComponent(String(p.id))}`;
    const desc = [title, p.department, p.work_location_option, locStr].filter(Boolean).join(' • ');

    jobs.push({
      externalId: String(p.id),
      source: `Eightfold • ${companyName}`,
      atsType: 'workday',
      company: companyName,
      title,
      location: locStr,
      workModel: inferWorkModel(`${locStr} ${p.work_location_option || ''}`, desc),
      publishedAt,
      isExactTimestamp: true,
      url,
      applyUrl: url,
      description: desc,
    });
  }
  return jobs;
}

async function crawlEightfoldPortal(
  origin: string,
  domain: string,
  companyName: string,
  freshnessHours: number,
  includeRemoteGlobal: boolean,
): Promise<{ total: number; jobs: RawJob[] }> {
  const url = `${origin}/api/apply/v2/jobs?domain=${encodeURIComponent(domain)}&location=Israel&start=0&num=25&sort_by=timestamp`;
  const res = await fetchWithTimeout(
    url,
    {
      headers: {
        Accept: 'application/json',
        Referer: `${origin}/careers`,
      },
    },
    10000,
  );
  if (!res.ok) throw new Error(`Eightfold HTTP ${res.status}`);
  const json = (await res.json()) as { positions?: EightfoldPosition[]; count?: number };
  if (!Array.isArray(json.positions)) {
    throw new Error('Eightfold unexpected response');
  }
  const jobs = parseEightfoldPositions(json.positions, companyName, origin, freshnessHours, includeRemoteGlobal);
  return { total: json.count ?? json.positions.length, jobs };
}

type WorkdayPublicFallback =
  | { kind: 'eightfold'; origin: string; domain: string; pageUrl: string }
  | { kind: 'career_page'; pageUrl: string };

const WORKDAY_PUBLIC_FALLBACKS: Record<string, WorkdayPublicFallback> = {
  nvidia: { kind: 'eightfold', origin: 'https://jobs.nvidia.com', domain: 'nvidia.com', pageUrl: 'https://jobs.nvidia.com/careers?location=Israel' },
  paypal: { kind: 'eightfold', origin: 'https://paypal.eightfold.ai', domain: 'paypal.com', pageUrl: 'https://paypal.eightfold.ai/careers?location=Israel' },
  qualcomm: { kind: 'eightfold', origin: 'https://careers.qualcomm.com', domain: 'qualcomm.com', pageUrl: 'https://careers.qualcomm.com/careers?location=Israel' },
  amdocs: { kind: 'eightfold', origin: 'https://jobs.amdocs.com', domain: 'amdocs.com', pageUrl: 'https://jobs.amdocs.com/careers?location=Israel' },
  amat: { kind: 'eightfold', origin: 'https://careers.appliedmaterials.com', domain: 'appliedmaterials.com', pageUrl: 'https://careers.appliedmaterials.com/careers?location=Israel' },
  intel: { kind: 'career_page', pageUrl: 'https://jobs.intel.com/en/search-jobs/Israel' },
  dell: { kind: 'career_page', pageUrl: 'https://jobs.dell.com/en/search-jobs/Israel' },
  mastercard: { kind: 'career_page', pageUrl: 'https://careers.mastercard.com/us/en/search-results?location=Israel' },
  hp: { kind: 'career_page', pageUrl: 'https://jobs.hp.com/search-results/?location=Israel' },
};

interface WorkdayPosting {
  title?: string;
  externalPath?: string;
  locationsText?: string;
  postedOn?: string;
  bulletFields?: string[];
}

/** Parses Workday "Posted Today" / "Posted Yesterday" / "Posted 3 Days Ago" / "Posted 30+ Days Ago". */
export function parseWorkdayPostedOn(postedOn: string, nowMs = Date.now()): string | null {
  const t = (postedOn || '').toLowerCase();
  if (!t) return null;
  if (t.includes('today') || t.includes('just posted')) return new Date(nowMs - 2 * 3600 * 1000).toISOString();
  if (t.includes('yesterday')) return new Date(nowMs - 24 * 3600 * 1000).toISOString();
  if (t.includes('30+')) return new Date(nowMs - 31 * 24 * 3600 * 1000).toISOString();
  const m = t.match(/(\d+)\s*day/);
  if (m) return new Date(nowMs - Number(m[1]) * 24 * 3600 * 1000).toISOString();
  return null;
}

/** identifier format: "host|tenant|site", e.g. "nvidia.wd5.myworkdayjobs.com|nvidia|NVIDIAExternalCareerSite" */
export function parseWorkdayIdentifier(identifier: string): { host: string; tenant: string; site: string } | null {
  const [host, tenant, site] = identifier.split('|').map((s) => s.trim());
  if (!host || !tenant || !site) return null;
  return { host, tenant, site };
}

export function parseWorkdayPostings(
  postings: WorkdayPosting[],
  companyName: string,
  host: string,
  site: string,
  freshnessHours: number,
  includeRemoteGlobal: boolean,
): RawJob[] {
  const jobs: RawJob[] = [];
  for (const p of postings) {
    if (!p.title || !p.externalPath) continue;
    const publishedAt = parseWorkdayPostedOn(p.postedOn || '');
    // Workday gives day granularity: allow a 24h margin over the freshness window
    if (!publishedAt || !isWithinFreshnessWindow(publishedAt, freshnessHours + 24)) continue;
    const location = p.locationsText || 'Israel';
    const multiLocation = /\d+\s+locations/i.test(location);
    if (!multiLocation && !matchesIsraelOrRemote(location, '', includeRemoteGlobal)) continue;

    const url = `https://${host}/en-US/${site}${p.externalPath}`;
    jobs.push({
      externalId: p.externalPath,
      source: `Workday • ${companyName}`,
      atsType: 'workday',
      company: companyName,
      title: p.title,
      location: multiLocation ? `Israel (${location})` : location,
      workModel: inferWorkModel(location, p.title),
      publishedAt,
      isExactTimestamp: false,
      url,
      applyUrl: url,
      description: `${p.title} — ${companyName} (${location}). ${(p.bulletFields || []).join(' | ')}`,
    });
  }
  return jobs;
}

const shardQueues = new Map<string, Promise<unknown>>();

function getWorkdayShard(host: string): string {
  const m = host.match(/\.(wd\d+)\./i);
  return m ? m[1].toLowerCase() : host.toLowerCase();
}

function runOnWorkdayShard<T>(host: string, fn: () => Promise<T>): Promise<T> {
  const shard = getWorkdayShard(host);
  const prev = shardQueues.get(shard) || Promise.resolve();
  const next = prev.then(async () => {
    await new Promise((r) => setTimeout(r, 2500));
    return fn();
  });
  shardQueues.set(
    shard,
    next.catch(() => undefined),
  );
  return next;
}

async function warmWorkdaySession(referer: string): Promise<{ cookieHeader: string; csrfToken?: string }> {
  try {
    const warm = await fetchWithTimeout(
      referer,
      {
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      },
      9000,
    );
    const hdrs = warm.headers as Headers & { getSetCookie?: () => string[] };
    const rawCookies = hdrs.getSetCookie?.() || (warm.headers.get('set-cookie') ? [warm.headers.get('set-cookie')!] : []);
    const cookiePairs: string[] = [];
    let csrfToken: string | undefined;
    for (const c of rawCookies) {
      const pair = c.split(';')[0]?.trim();
      if (!pair) continue;
      cookiePairs.push(pair);
      if (pair.startsWith('CALYPSO_CSRF_TOKEN=')) {
        csrfToken = pair.slice('CALYPSO_CSRF_TOKEN='.length);
      }
    }
    return { cookieHeader: cookiePairs.join('; '), csrfToken };
  } catch {
    return { cookieHeader: '' };
  }
}

export async function crawlWorkday(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const parsed = parseWorkdayIdentifier(ctx.source.identifier);
  if (!parsed) throw new Error('מזהה Workday לא תקין (פורמט נדרש: host|tenant|site)');
  const { host, tenant, site } = parsed;
  const fallback = WORKDAY_PUBLIC_FALLBACKS[tenant.toLowerCase()];

  if (fallback?.kind === 'eightfold') {
    try {
      return await crawlEightfoldPortal(
        fallback.origin,
        fallback.domain,
        ctx.source.name,
        ctx.freshnessHours,
        ctx.includeRemoteGlobal,
      );
    } catch {
      // Fall back to Workday CXS or Playwright career page
    }
  }

  const endpoint = `https://${host}/wday/cxs/${tenant}/${site}/jobs`;
  const referer = `https://${host}/en-US/${site}`;

  try {
    return await runOnWorkdayShard(host, async () => {
      const all: WorkdayPosting[] = [];
      let total = 0;
      let session = await warmWorkdaySession(referer);

      for (let offset = 0; offset < 40; offset += 20) {
        const doPost = () =>
          fetchWithTimeout(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
              Origin: `https://${host}`,
              Referer: referer,
              ...(session.cookieHeader ? { Cookie: session.cookieHeader } : {}),
              ...(session.csrfToken ? { 'X-CALYPSO-CSRF-TOKEN': session.csrfToken } : {}),
            },
            body: JSON.stringify({ appliedFacets: {}, limit: 20, offset, searchText: 'Israel' }),
          });

        let res = await doPost();
        if (res.status === 429 || res.status === 403) {
          const retryAfterSec = Number(res.headers.get('retry-after') || '0');
          const waitMs =
            Number.isFinite(retryAfterSec) && retryAfterSec > 0
              ? Math.min(8000, retryAfterSec * 1000)
              : 4000;
          await new Promise((r) => setTimeout(r, waitMs));
          session = await warmWorkdaySession(referer);
          res = await doPost();
        }

        if (!res.ok) throw new Error(`Workday HTTP ${res.status}`);
        const json = (await res.json()) as { total?: number; jobPostings?: WorkdayPosting[] };
        const page = json.jobPostings || [];
        if (offset === 0) total = json.total ?? page.length;
        all.push(...page);
        if (page.length < 20) break;
      }

      return {
        total,
        jobs: parseWorkdayPostings(all, ctx.source.name, host, site, ctx.freshnessHours, ctx.includeRemoteGlobal),
      };
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if ((msg.includes('429') || msg.includes('403')) && fallback) {
      const pw = await crawlCareerPageWithPlaywright(fallback.pageUrl, ctx.source.name, {
        freshnessHours: ctx.freshnessHours,
      });
      return { total: pw.jobs.length, jobs: pw.jobs };
    }
    throw err;
  }
}
