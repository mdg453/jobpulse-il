import {
  fetchWithTimeout,
  inferWorkModel,
  isWithinFreshnessWindow,
  matchesIsraelOrRemote,
  type AdapterContext,
  type RawJob,
} from './types.js';

interface SmartRecruitersPosting {
  id: string;
  name: string;
  releasedDate?: string;
  location?: { city?: string; country?: string; remote?: boolean; fullLocation?: string };
  company?: { name?: string };
}

export function parseSmartRecruitersPostings(
  postings: SmartRecruitersPosting[],
  slug: string,
  companyName: string,
  freshnessHours: number,
  includeRemoteGlobal: boolean,
): RawJob[] {
  const jobs: RawJob[] = [];
  for (const p of postings) {
    if (!p.releasedDate || !isWithinFreshnessWindow(p.releasedDate, freshnessHours)) continue;
    const loc =
      p.location?.fullLocation ||
      [p.location?.city, p.location?.country?.toUpperCase() === 'IL' ? 'Israel' : p.location?.country]
        .filter(Boolean)
        .join(', ') ||
      (p.location?.remote ? 'Remote' : 'Israel');
    const isIl = (p.location?.country || '').toLowerCase() === 'il';
    if (!isIl && !matchesIsraelOrRemote(loc, '', includeRemoteGlobal)) continue;

    const url = `https://jobs.smartrecruiters.com/${slug}/${p.id}`;
    jobs.push({
      externalId: p.id,
      source: `SmartRecruiters • ${companyName}`,
      atsType: 'smartrecruiters',
      company: p.company?.name || companyName,
      title: p.name,
      location: loc,
      workModel: p.location?.remote ? 'remote' : inferWorkModel(loc, p.name),
      publishedAt: new Date(p.releasedDate).toISOString(),
      isExactTimestamp: true,
      url,
      applyUrl: url,
      description: `${p.name} — ${companyName} (${loc})`,
    });
  }
  return jobs;
}

export async function crawlSmartRecruiters(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const slug = ctx.source.identifier;
  const res = await fetchWithTimeout(
    `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(slug)}/postings?limit=100&country=il`,
  );
  if (!res.ok) throw new Error(`SmartRecruiters HTTP ${res.status}`);
  const json = (await res.json()) as { totalFound?: number; content?: SmartRecruitersPosting[] };
  const content = json.content || [];
  return {
    total: json.totalFound ?? content.length,
    jobs: parseSmartRecruitersPostings(content, slug, ctx.source.name, ctx.freshnessHours, ctx.includeRemoteGlobal),
  };
}
