import { crawlCareerPageWithPlaywright } from './careerSitePlaywright.js';
import {
  fetchWithTimeout,
  inferWorkModel,
  isWithinFreshnessWindow,
  stripHtml,
  type AdapterContext,
  type RawJob,
} from './types.js';

/** Amazon public jobs JSON search, filtered to Israel. */
export async function crawlAmazonJobs(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const url =
    'https://www.amazon.jobs/en/search.json?normalized_country_code%5B%5D=ISR&result_limit=100&sort=recent&offset=0';
  const res = await fetchWithTimeout(url);
  if (!res.ok) throw new Error(`Amazon Jobs HTTP ${res.status}`);
  const json = (await res.json()) as {
    hits?: number;
    jobs?: Array<{
      id_icims?: string;
      title?: string;
      posted_date?: string;
      job_path?: string;
      normalized_location?: string;
      location?: string;
      description_short?: string;
      company_name?: string;
    }>;
  };
  const list = json.jobs || [];
  const jobs: RawJob[] = [];
  for (const j of list) {
    if (!j.title || !j.job_path || !j.posted_date) continue;
    const ts = Date.parse(j.posted_date);
    if (Number.isNaN(ts)) continue;
    const publishedAt = new Date(ts).toISOString();
    if (!isWithinFreshnessWindow(publishedAt, ctx.freshnessHours + 24)) continue;
    const loc = j.normalized_location || j.location || 'Israel';
    const link = `https://www.amazon.jobs${j.job_path}`;
    jobs.push({
      externalId: j.id_icims || j.job_path,
      source: 'Amazon Jobs (Israel)',
      atsType: 'amazon_jobs',
      company: j.company_name || 'Amazon',
      title: j.title,
      location: loc,
      workModel: inferWorkModel(loc, j.description_short || ''),
      publishedAt,
      isExactTimestamp: false,
      url: link,
      applyUrl: link,
      description: stripHtml(j.description_short || '') || j.title,
    });
  }
  return { total: json.hits ?? list.length, jobs };
}

/** Microsoft careers (Eightfold-based site since 2025, with legacy API fallback), filtered to Israel. */
export async function crawlMicrosoftCareers(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  try {
    const res = await fetchWithTimeout(
      'https://apply.careers.microsoft.com/api/pcsx/search?domain=microsoft.com&query=&location=Israel&start=0&sort_by=timestamp',
    );
    if (res.ok) {
      const json = (await res.json()) as {
        data?: {
          count?: number;
          positions?: Array<{
            id?: number | string;
            name?: string;
            locations?: string[];
            postedTs?: number;
            positionUrl?: string;
            workLocationOption?: string;
          }>;
        };
      };
      const list = json.data?.positions || [];
      const jobs: RawJob[] = [];
      for (const p of list) {
        if (!p.id || !p.name || !p.postedTs) continue;
        const publishedAt = new Date(p.postedTs * (p.postedTs < 1e12 ? 1000 : 1)).toISOString();
        if (!isWithinFreshnessWindow(publishedAt, ctx.freshnessHours)) continue;
        const loc = (p.locations || []).join(' / ') || 'Israel';
        const link = p.positionUrl
          ? new URL(p.positionUrl, 'https://apply.careers.microsoft.com').toString()
          : `https://apply.careers.microsoft.com/careers/job/${p.id}`;
        jobs.push({
          externalId: String(p.id),
          source: 'Microsoft Careers (Israel)',
          atsType: 'microsoft_careers',
          company: 'Microsoft',
          title: p.name,
          location: loc,
          workModel: inferWorkModel(`${loc} ${p.workLocationOption || ''}`, ''),
          publishedAt,
          isExactTimestamp: true,
          url: link,
          applyUrl: link,
          description: `${p.name} — Microsoft (${loc})`,
        });
      }
      return { total: json.data?.count ?? list.length, jobs };
    }
  } catch {
    // fall back to legacy API below
  }
  return crawlMicrosoftCareersLegacy(ctx);
}

async function crawlMicrosoftCareersLegacy(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const url =
    'https://gcsservices.careers.microsoft.com/search/api/v1/search?lc=Israel&l=en_us&pg=1&pgSz=50&o=Recent&flt=true';
  try {
    const res = await fetchWithTimeout(url);
    if (res.ok) {
      const json = (await res.json()) as {
        operationResult?: {
          result?: {
            totalJobs?: number;
            jobs?: Array<{
              jobId?: string;
              title?: string;
              postingDate?: string;
              properties?: { primaryLocation?: string; description?: string; workSiteFlexibility?: string };
            }>;
          };
        };
      };
      const list = json.operationResult?.result?.jobs || [];
      const jobs: RawJob[] = [];
      for (const j of list) {
        if (!j.jobId || !j.title || !j.postingDate) continue;
        if (!isWithinFreshnessWindow(j.postingDate, ctx.freshnessHours)) continue;
        const loc = j.properties?.primaryLocation || 'Israel';
        const desc = stripHtml(j.properties?.description || '');
        const link = `https://jobs.careers.microsoft.com/global/en/job/${j.jobId}`;
        jobs.push({
          externalId: j.jobId,
          source: 'Microsoft Careers (Israel)',
          atsType: 'microsoft_careers',
          company: 'Microsoft',
          title: j.title,
          location: loc,
          workModel: inferWorkModel(`${loc} ${j.properties?.workSiteFlexibility || ''}`, desc),
          publishedAt: new Date(j.postingDate).toISOString(),
          isExactTimestamp: true,
          url: link,
          applyUrl: link,
          description: desc || j.title,
        });
      }
      return { total: json.operationResult?.result?.totalJobs ?? list.length, jobs };
    }
  } catch {
    // Fall back to Playwright browser rendering of Microsoft Careers Israel page
  }

  const pw = await crawlCareerPageWithPlaywright(
    'https://apply.careers.microsoft.com/careers?location=Israel',
    'Microsoft',
    { requireIsraelInText: true, freshnessHours: ctx.freshnessHours },
  );
  return { total: pw.jobs.length, jobs: pw.jobs };
}
