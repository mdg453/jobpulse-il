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

interface GreenhouseJob {
  id: number;
  title: string;
  absolute_url: string;
  location?: { name?: string };
  updated_at?: string;
  first_published?: string;
  content?: string;
}

export function parseGreenhouseJobs(
  payload: { jobs?: GreenhouseJob[] },
  companyName: string,
  freshnessHours: number,
  includeRemoteGlobal: boolean,
): { total: number; jobs: RawJob[] } {
  const list = payload.jobs || [];
  const jobs: RawJob[] = [];

  for (const j of list) {
    const publishedAt = j.first_published || j.updated_at || '';
    if (!publishedAt || !isWithinFreshnessWindow(publishedAt, freshnessHours)) continue;

    const location = j.location?.name || 'Israel';
    const desc = stripHtml(j.content || '');
    if (!matchesIsraelOrRemote(location, desc, includeRemoteGlobal)) continue;

    jobs.push({
      externalId: String(j.id),
      source: `Greenhouse • ${companyName}`,
      atsType: 'greenhouse',
      company: companyName,
      title: j.title,
      location,
      workModel: inferWorkModel(location, desc),
      publishedAt: new Date(publishedAt).toISOString(),
      isExactTimestamp: true,
      url: j.absolute_url,
      applyUrl: `${j.absolute_url}#app`,
      applyEmail: extractEmailFromText(desc),
      description: desc || j.title,
    });
  }

  return { total: list.length, jobs };
}

export async function crawlGreenhouse(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const endpoint = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(ctx.source.identifier)}/jobs?content=true`;
  const res = await fetchWithTimeout(endpoint);
  if (!res.ok) {
    throw new Error(`Greenhouse HTTP ${res.status}`);
  }
  const json = (await res.json()) as { jobs?: GreenhouseJob[] };
  return parseGreenhouseJobs(json, ctx.source.name, ctx.freshnessHours, ctx.includeRemoteGlobal);
}
