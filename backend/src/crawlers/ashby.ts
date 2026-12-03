import {
  extractEmailFromText,
  fetchWithTimeout,
  inferWorkModel,
  isWithinFreshnessWindow,
  matchesIsraelOrRemote,
  stripHtml,
  type AdapterContext,
  type RawJob,
} from './types.js';

interface AshbyJob {
  id: string;
  title: string;
  location?: string;
  isRemote?: boolean;
  publishedAt?: string;
  jobUrl?: string;
  applyUrl?: string;
  descriptionPlain?: string;
  descriptionHtml?: string;
}

export function parseAshbyJobs(
  payload: { jobs?: AshbyJob[] },
  companyName: string,
  freshnessHours: number,
  includeRemoteGlobal: boolean,
): { total: number; jobs: RawJob[] } {
  const list = payload.jobs || [];
  const jobs: RawJob[] = [];

  for (const j of list) {
    const publishedAt = j.publishedAt || '';
    if (!publishedAt || !isWithinFreshnessWindow(publishedAt, freshnessHours)) continue;

    const location = j.location || (j.isRemote ? 'Remote' : '');
    const desc = j.descriptionPlain || stripHtml(j.descriptionHtml || '');
    if (!matchesIsraelOrRemote(location, desc, includeRemoteGlobal)) continue;

    jobs.push({
      externalId: j.id,
      source: `Ashby • ${companyName}`,
      atsType: 'ashby',
      company: companyName,
      title: j.title,
      location: location || 'Remote / Israel',
      workModel: j.isRemote ? 'remote' : inferWorkModel(location, desc),
      publishedAt: new Date(publishedAt).toISOString(),
      isExactTimestamp: true,
      url: j.jobUrl || j.applyUrl || '',
      applyUrl: j.applyUrl || j.jobUrl || '',
      applyEmail: extractEmailFromText(desc),
      description: desc || j.title,
    });
  }

  return { total: list.length, jobs };
}

export async function crawlAshby(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const endpoint = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(ctx.source.identifier)}`;
  const res = await fetchWithTimeout(endpoint);
  if (!res.ok) {
    throw new Error(`Ashby HTTP ${res.status}`);
  }
  const json = (await res.json()) as { jobs?: AshbyJob[] };
  return parseAshbyJobs(json, ctx.source.name, ctx.freshnessHours, ctx.includeRemoteGlobal);
}
