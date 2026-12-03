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

export async function crawlWorkday(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const parsed = parseWorkdayIdentifier(ctx.source.identifier);
  if (!parsed) throw new Error('מזהה Workday לא תקין (פורמט נדרש: host|tenant|site)');
  const { host, tenant, site } = parsed;
  const endpoint = `https://${host}/wday/cxs/${tenant}/${site}/jobs`;

  const all: WorkdayPosting[] = [];
  let total = 0;
  for (let offset = 0; offset < 60; offset += 20) {
    const res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ appliedFacets: {}, limit: 20, offset, searchText: 'Israel' }),
    });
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
}
