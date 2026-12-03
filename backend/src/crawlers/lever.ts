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

interface LeverPosting {
  id: string;
  text: string;
  hostedUrl: string;
  applyUrl: string;
  createdAt: number;
  categories?: {
    location?: string;
    commitment?: string;
    team?: string;
  };
  descriptionPlain?: string;
  description?: string;
  additionalPlain?: string;
}

export function parseLeverJobs(
  list: LeverPosting[],
  companyName: string,
  freshnessHours: number,
  includeRemoteGlobal: boolean,
): { total: number; jobs: RawJob[] } {
  const jobs: RawJob[] = [];

  for (const j of list) {
    const publishedAt = j.createdAt ? new Date(j.createdAt).toISOString() : '';
    if (!publishedAt || !isWithinFreshnessWindow(publishedAt, freshnessHours)) continue;

    const location = j.categories?.location || '';
    const desc = (j.descriptionPlain || stripHtml(j.description || '') || '') + '\n' + (j.additionalPlain || '');
    if (!matchesIsraelOrRemote(location, desc, includeRemoteGlobal)) continue;

    jobs.push({
      externalId: j.id,
      source: `Lever • ${companyName}`,
      atsType: 'lever',
      company: companyName,
      title: j.text,
      location: location || 'Israel',
      workModel: inferWorkModel(location, desc),
      publishedAt,
      isExactTimestamp: true,
      url: j.hostedUrl,
      applyUrl: j.applyUrl || `${j.hostedUrl}/apply`,
      applyEmail: extractEmailFromText(desc),
      description: desc.trim() || j.text,
    });
  }

  return { total: list.length, jobs };
}

export async function crawlLever(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const endpoint = `https://api.lever.co/v0/postings/${encodeURIComponent(ctx.source.identifier)}?mode=json`;
  const res = await fetchWithTimeout(endpoint);
  if (!res.ok) {
    throw new Error(`Lever HTTP ${res.status}`);
  }
  const json = (await res.json()) as LeverPosting[];
  return parseLeverJobs(Array.isArray(json) ? json : [], ctx.source.name, ctx.freshnessHours, ctx.includeRemoteGlobal);
}
