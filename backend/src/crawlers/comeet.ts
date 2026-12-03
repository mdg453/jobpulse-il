import * as cheerio from 'cheerio';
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

interface ComeetPosition {
  uid: string;
  name: string;
  location?: { name?: string; country?: string; is_remote?: boolean } | string;
  time_updated?: string;
  url_comeet_hosted_page?: string;
  url_active_page?: string;
  details?: Array<{ name?: string; value?: string }>;
  employment_type?: string;
}

export function parseComeetPositions(
  positions: ComeetPosition[],
  companyName: string,
  freshnessHours: number,
  includeRemoteGlobal: boolean,
): { total: number; jobs: RawJob[] } {
  const jobs: RawJob[] = [];

  for (const p of positions) {
    const publishedRaw = p.time_updated || '';
    const publishedIso = publishedRaw ? new Date(publishedRaw).toISOString() : '';
    const hasExact = Boolean(publishedIso && !Number.isNaN(Date.parse(publishedIso)));
    if (hasExact && !isWithinFreshnessWindow(publishedIso, freshnessHours)) continue;

    const location =
      typeof p.location === 'string'
        ? p.location
        : [p.location?.name, p.location?.country].filter(Boolean).join(', ') || 'Israel';
    const detailsText = (p.details || []).map((d) => `${d.name || ''}: ${stripHtml(d.value || '')}`).join('\n');

    if (!matchesIsraelOrRemote(location, detailsText, includeRemoteGlobal)) continue;

    const url = p.url_comeet_hosted_page || p.url_active_page || '';
    if (!url) continue;

    jobs.push({
      externalId: p.uid || url,
      source: `Comeet • ${companyName}`,
      atsType: 'comeet',
      company: companyName,
      title: p.name,
      location,
      workModel:
        typeof p.location === 'object' && p.location?.is_remote
          ? 'remote'
          : inferWorkModel(location, detailsText),
      publishedAt: hasExact ? publishedIso : new Date().toISOString(),
      isExactTimestamp: hasExact,
      url,
      applyUrl: url,
      applyEmail: extractEmailFromText(detailsText),
      description: detailsText || p.name,
    });
  }

  return { total: positions.length, jobs };
}

export async function crawlComeet(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  // Supports either "uid:token" identifier for Comeet Careers API 2.0 or public Comeet careers URL
  if (!ctx.source.identifier.startsWith('http') && ctx.source.identifier.includes(':')) {
    const [uid, token] = ctx.source.identifier.split(':');
    const apiUrl = `https://www.comeet.co/careers-api/2.0/company/${encodeURIComponent(uid)}/positions?token=${encodeURIComponent(token)}&details=true`;
    const res = await fetchWithTimeout(apiUrl);
    if (!res.ok) throw new Error(`Comeet API HTTP ${res.status}`);
    const positions = (await res.json()) as ComeetPosition[];
    return parseComeetPositions(
      Array.isArray(positions) ? positions : [],
      ctx.source.name,
      ctx.freshnessHours,
      ctx.includeRemoteGlobal,
    );
  }

  const pageUrl = ctx.source.identifier.startsWith('http') ? ctx.source.identifier : ctx.source.url;
  const res = await fetchWithTimeout(pageUrl);
  if (!res.ok) throw new Error(`Comeet page HTTP ${res.status}`);
  const html = await res.text();
  const match = html.match(/COMPANY_POSITIONS_DATA\s*=\s*(\[[\s\S]*?\]);/);
  if (match?.[1]) {
    const positions = JSON.parse(match[1]) as ComeetPosition[];
    return parseComeetPositions(positions, ctx.source.name, ctx.freshnessHours, ctx.includeRemoteGlobal);
  }

  // Fallback HTML link parsing for Comeet hosted boards
  const $ = cheerio.load(html);
  const items: ComeetPosition[] = [];
  $('a[href*="/jobs/"]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const title = $(el).text().trim();
    if (title && href) {
      const fullUrl = href.startsWith('http') ? href : new URL(href, pageUrl).toString();
      items.push({ uid: fullUrl, name: title, url_comeet_hosted_page: fullUrl, location: 'Israel' });
    }
  });
  return parseComeetPositions(items, ctx.source.name, ctx.freshnessHours, ctx.includeRemoteGlobal);
}
