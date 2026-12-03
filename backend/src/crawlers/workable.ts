import {
  fetchWithTimeout,
  inferWorkModel,
  isWithinFreshnessWindow,
  matchesIsraelOrRemote,
  type AdapterContext,
  type RawJob,
} from './types.js';

interface WorkableJob {
  title: string;
  shortcode: string;
  url: string;
  application_url?: string;
  published_on?: string;
  city?: string;
  country?: string;
  telecommuting?: boolean;
  department?: string;
}

export function parseWorkableJobs(
  payload: { jobs?: WorkableJob[] },
  companyName: string,
  freshnessHours: number,
  includeRemoteGlobal: boolean,
): { total: number; jobs: RawJob[] } {
  const list = payload.jobs || [];
  const jobs: RawJob[] = [];

  for (const j of list) {
    const publishedRaw = j.published_on || '';
    const publishedIso = publishedRaw ? new Date(publishedRaw).toISOString() : '';
    if (!publishedIso || !isWithinFreshnessWindow(publishedIso, freshnessHours)) continue;

    const location = [j.city, j.country].filter(Boolean).join(', ') || (j.telecommuting ? 'Remote' : '');
    const desc = `${j.title} ${j.department || ''} ${location}`;
    if (!matchesIsraelOrRemote(location, desc, includeRemoteGlobal)) continue;

    jobs.push({
      externalId: j.shortcode,
      source: `Workable • ${companyName}`,
      atsType: 'workable',
      company: companyName,
      title: j.title,
      location: location || 'Israel',
      workModel: j.telecommuting ? 'remote' : inferWorkModel(location, desc),
      publishedAt: publishedIso,
      isExactTimestamp: true,
      url: j.url,
      applyUrl: j.application_url || `${j.url}#apply`,
      description: `${j.title}${j.department ? ` | Department: ${j.department}` : ''} | Location: ${location}`,
    });
  }

  return { total: list.length, jobs };
}

export async function crawlWorkable(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const endpoint = `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(ctx.source.identifier)}`;
  const res = await fetchWithTimeout(endpoint);
  if (!res.ok) {
    throw new Error(`Workable HTTP ${res.status}`);
  }
  const json = (await res.json()) as { jobs?: WorkableJob[] };
  return parseWorkableJobs(json, ctx.source.name, ctx.freshnessHours, ctx.includeRemoteGlobal);
}
