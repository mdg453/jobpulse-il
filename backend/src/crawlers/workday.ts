import {
  fetchWithTimeout,
  inferWorkModel,
  isWithinFreshnessWindow,
  matchesIsraelOrRemote,
  type AdapterContext,
  type RawJob,
} from './types.js';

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
  const endpoint = `https://${host}/wday/cxs/${tenant}/${site}/jobs`;
  const referer = `https://${host}/en-US/${site}`;

  return runOnWorkdayShard(host, async () => {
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
}
