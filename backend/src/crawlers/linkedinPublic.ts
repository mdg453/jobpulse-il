import * as cheerio from 'cheerio';
import {
  fetchWithTimeout,
  inferWorkModel,
  isWithinFreshnessWindow,
  type AdapterContext,
  type RawJob,
} from './types.js';

export function parseLinkedInPublicCards(
  html: string,
  freshnessHours: number,
): { total: number; jobs: RawJob[] } {
  const $ = cheerio.load(html);
  const cards = $('li, div.base-card').toArray();
  const jobs: RawJob[] = [];
  const seen = new Set<string>();

  for (const el of cards) {
    const card = $(el);
    const title = card.find('.base-search-card__title, h3').first().text().trim();
    const company = card.find('.base-search-card__subtitle, h4').first().text().trim();
    const location = card.find('.job-search-card__location').first().text().trim() || 'Israel';
    const linkEl = card.find('a.base-card__full-link, a[href*="/jobs/view/"]').first();
    const rawUrl = linkEl.attr('href') || '';
    const url = rawUrl.split('?')[0];
    const timeAttr = card.find('time').first().attr('datetime') || '';

    if (!title || !company || !url || seen.has(url)) continue;
    seen.add(url);

    let publishedAt = new Date().toISOString();
    let isExactTimestamp = false;
    if (timeAttr) {
      const parsed = Date.parse(timeAttr);
      if (!Number.isNaN(parsed)) {
        publishedAt = new Date(parsed).toISOString();
        isExactTimestamp = timeAttr.includes('T');
        // LinkedIn <time datetime="YYYY-MM-DD"> represents date-only; keep if within freshnessHours + 24h margin when date-only
        const windowHours = isExactTimestamp ? freshnessHours : Math.max(freshnessHours, 36);
        if (!isWithinFreshnessWindow(publishedAt, windowHours)) continue;
      }
    }

    const idMatch = url.match(/-(\d+)(?:\/)?$/);
    const externalId = idMatch?.[1] || url;

    jobs.push({
      externalId,
      source: 'LinkedIn Israel (24h)',
      atsType: 'linkedin',
      company,
      title,
      location,
      workModel: inferWorkModel(location, title),
      publishedAt,
      isExactTimestamp,
      url,
      applyUrl: url,
      description: `${title} at ${company} (${location}) — פורסם ב-LinkedIn ב-24 השעות האחרונות.`,
    });
  }

  return { total: seen.size, jobs };
}

export async function crawlLinkedInPublic(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const queries = ctx.searchKeywords.length > 0 ? ctx.searchKeywords.slice(0, 2) : ['Software Engineer'];
  const allJobs: RawJob[] = [];
  let total = 0;

  for (const kw of queries) {
    const endpoint = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=${encodeURIComponent(
      kw,
    )}&location=${encodeURIComponent(ctx.source.identifier || 'Israel')}&f_TPR=r86400&start=0`;

    const res = await fetchWithTimeout(endpoint, {
      headers: { 'Accept-Language': 'en-US,en;q=0.9,he;q=0.8' },
    });

    if (res.status === 429 || res.status === 999 || res.status === 403) {
      // Keep whatever we already collected from earlier queries instead of failing the whole source
      if (allJobs.length > 0) break;
      throw new Error(`LinkedIn הגביל זמנית סריקה ציבורית (HTTP ${res.status}) — ינסה שוב בסריקה הבאה`);
    }
    if (!res.ok) {
      throw new Error(`LinkedIn HTTP ${res.status}`);
    }

    const html = await res.text();
    if (html.includes('/authwall') || html.includes('captcha')) {
      throw new Error('LinkedIn הציג דרישת התחברות / אימות אנושי — דילוג בטוח');
    }

    const parsed = parseLinkedInPublicCards(html, ctx.freshnessHours);
    total += parsed.total;
    allJobs.push(...parsed.jobs);
    await new Promise((r) => setTimeout(r, 1500));
  }

  // Enrich a few LinkedIn jobs with public description (slowly, to avoid HTTP 429 rate limiting)
  for (const job of allJobs.slice(0, 3)) {
    try {
      await new Promise((r) => setTimeout(r, 1200));
      const detailUrl = `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${encodeURIComponent(job.externalId)}`;
      const res = await fetchWithTimeout(detailUrl, {}, 8000);
      if (res.status === 429) break;
      if (res.ok) {
        const html = await res.text();
        const $ = cheerio.load(html);
        const desc = $('.show-more-less-html__markup, .description__text').text().replace(/\s+/g, ' ').trim();
        if (desc) {
          job.description = desc.slice(0, 5000);
          job.workModel = inferWorkModel(job.location, desc);
        }
      }
    } catch {
      // keep summary fallback
    }
  }

  return { total, jobs: allJobs };
}
