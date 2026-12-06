import * as cheerio from 'cheerio';
import {
  fetchWithTimeout,
  inferWorkModel,
  isWithinFreshnessWindow,
  USER_AGENT,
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

/** Extracts an external ATS apply URL (e.g. Greenhouse/Lever/Comeet) from LinkedIn's public jobPosting HTML if present. */
export function extractLinkedInExternalApplyUrl(html: string): string | null {
  const $ = cheerio.load(html);
  const candidates: string[] = [];

  const codeRaw = $('#applyUrl').html() || $('#applyUrl').text() || '';
  const commentMatch = codeRaw.match(/https?:\/\/[^\s"'<>]+/);
  if (commentMatch?.[0]) candidates.push(commentMatch[0]);

  $('a[data-tracking-control-name*="apply-link-offsite"], a.apply-button[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (href) candidates.push(href);
  });

  for (let raw of candidates) {
    raw = raw.replace(/&amp;/g, '&').replace(/\\u002F/g, '/');
    try {
      const parsed = new URL(raw);
      if (parsed.hostname.includes('linkedin.com') && parsed.searchParams.get('url')) {
        raw = decodeURIComponent(parsed.searchParams.get('url')!);
      }
      const finalUrl = new URL(raw);
      if (!finalUrl.hostname.includes('linkedin.com')) {
        return finalUrl.toString();
      }
    } catch {
      // ignore invalid URL
    }
  }
  return null;
}

export async function resolveLinkedInExternalApplyUrl(externalId: string): Promise<string | null> {
  if (!externalId || externalId.startsWith('http')) return null;
  try {
    const detailUrl = `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${encodeURIComponent(externalId)}`;
    const res = await fetchWithTimeout(detailUrl, {}, 8000);
    if (!res.ok) return null;
    const html = await res.text();
    return extractLinkedInExternalApplyUrl(html);
  } catch {
    return null;
  }
}

function selectBalancedLinkedInQueries(keywords: string[]): string[] {
  const clean = Array.from(new Set(keywords.map((k) => k.trim()).filter(Boolean)));
  if (clean.length === 0) return ['Software Engineer'];
  const he = clean.filter((k) => /[\u0590-\u05FF]/.test(k)).slice(0, 2);
  const en = clean.filter((k) => !/[\u0590-\u05FF]/.test(k)).slice(0, 2);
  const combined: string[] = [];
  for (let i = 0; i < 2 && combined.length < 3; i++) {
    if (i < en.length && combined.length < 3) combined.push(en[i]);
    if (i < he.length && combined.length < 3) combined.push(he[i]);
  }
  return combined.length > 0 ? combined : clean.slice(0, 3);
}

function hasLinkedInAuthOrCaptcha(html: string): boolean {
  const lower = html.toLowerCase();
  return (
    lower.includes('/authwall') ||
    lower.includes('/checkpoint') ||
    lower.includes('g-recaptcha') ||
    lower.includes('cf-turnstile') ||
    lower.includes('verify you are human') ||
    lower.includes('security verification')
  );
}

async function crawlLinkedInWithPlaywright(
  queries: string[],
  location: string,
  tprSeconds: number,
  freshnessHours: number,
): Promise<{ total: number; jobs: RawJob[]; blockedReason?: string }> {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  const allJobs: RawJob[] = [];
  const seenUrls = new Set<string>();
  let total = 0;
  let blockedReason: string | undefined;

  try {
    const context = await browser.newContext({
      locale: 'en-US',
      userAgent: USER_AGENT,
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);

    for (const kw of queries) {
      const searchUrl = `https://www.linkedin.com/jobs/search?keywords=${encodeURIComponent(
        kw,
      )}&location=${encodeURIComponent(location)}&f_TPR=r${tprSeconds}`;

      try {
        await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 22000 });
        await page.waitForTimeout(2500);

        const currentUrl = page.url();
        const htmlInitial = await page.content();
        if (currentUrl.includes('/authwall') || currentUrl.includes('/uas/login') || hasLinkedInAuthOrCaptcha(htmlInitial)) {
          blockedReason = 'LinkedIn הציג דרישת התחברות / אימות אנושי — דילוג בטוח';
          break;
        }

        // Gentle scroll twice to reveal more public cards
        for (let s = 0; s < 2; s++) {
          await page.evaluate(() => window.scrollBy(0, 1200)).catch(() => undefined);
          await page.waitForTimeout(800);
        }

        const html = await page.content();
        if (hasLinkedInAuthOrCaptcha(html)) {
          blockedReason = 'LinkedIn הציג דרישת התחברות / אימות אנושי — דילוג בטוח';
          break;
        }

        const parsed = parseLinkedInPublicCards(html, freshnessHours);
        total += parsed.total;
        for (const job of parsed.jobs) {
          if (!seenUrls.has(job.url)) {
            seenUrls.add(job.url);
            allJobs.push(job);
          }
        }
        await page.waitForTimeout(1500);
      } catch {
        // try next query
      }
    }

    return { total, jobs: allJobs, blockedReason };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

export async function crawlLinkedInPublic(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const queries = selectBalancedLinkedInQueries(ctx.searchKeywords);
  const location = ctx.source.identifier || 'Israel';
  const tprSeconds = Math.max(86400, Math.round((ctx.freshnessHours || 24) * 3600));
  const allJobs: RawJob[] = [];
  const seenUrls = new Set<string>();
  let total = 0;
  let rateLimited = false;
  const unresolvedForPlaywright: string[] = [];

  for (const kw of queries) {
    let querySucceeded = false;

    // Tier 1: Public SSR Search Page with browser navigation headers (less throttled than guest API)
    const ssrUrl = `https://www.linkedin.com/jobs/search?keywords=${encodeURIComponent(
      kw,
    )}&location=${encodeURIComponent(location)}&f_TPR=r${tprSeconds}&position=1&pageNum=0`;

    try {
      const ssrRes = await fetchWithTimeout(ssrUrl, {
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9,he;q=0.8',
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Upgrade-Insecure-Requests': '1',
        },
      });
      if (ssrRes.ok) {
        const html = await ssrRes.text();
        if (hasLinkedInAuthOrCaptcha(html)) {
          throw new Error('LinkedIn הציג דרישת התחברות / אימות אנושי — דילוג בטוח');
        }
        const parsed = parseLinkedInPublicCards(html, ctx.freshnessHours);
        if (parsed.jobs.length > 0) {
          total += parsed.total;
          for (const job of parsed.jobs) {
            if (!seenUrls.has(job.url)) {
              seenUrls.add(job.url);
              allJobs.push(job);
            }
          }
          querySucceeded = true;
        }
      } else if (ssrRes.status === 429 || ssrRes.status === 999 || ssrRes.status === 403) {
        rateLimited = true;
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('אימות אנושי')) throw err;
    }

    // Tier 2: Guest API with backoff & page 2 (start=0, 25)
    if (!querySucceeded) {
      await new Promise((r) => setTimeout(r, 2500));
      for (const start of [0, 25]) {
        const endpoint = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=${encodeURIComponent(
          kw,
        )}&location=${encodeURIComponent(location)}&f_TPR=r${tprSeconds}&start=${start}`;

        try {
          const res = await fetchWithTimeout(endpoint, {
            headers: { 'Accept-Language': 'en-US,en;q=0.9,he;q=0.8' },
          });
          if (res.status === 429 || res.status === 999 || res.status === 403) {
            rateLimited = true;
            break;
          }
          if (!res.ok) break;
          const html = await res.text();
          if (hasLinkedInAuthOrCaptcha(html)) {
            throw new Error('LinkedIn הציג דרישת התחברות / אימות אנושי — דילוג בטוח');
          }
          const parsed = parseLinkedInPublicCards(html, ctx.freshnessHours);
          if (parsed.jobs.length > 0) {
            querySucceeded = true;
            total += parsed.total;
            for (const job of parsed.jobs) {
              if (!seenUrls.has(job.url)) {
                seenUrls.add(job.url);
                allJobs.push(job);
              }
            }
          }
          if (parsed.total < 10) break;
          await new Promise((r) => setTimeout(r, 1500));
        } catch (err) {
          if (err instanceof Error && err.message.includes('אימות אנושי')) throw err;
          break;
        }
      }
    }

    if (!querySucceeded) {
      unresolvedForPlaywright.push(kw);
    }
    await new Promise((r) => setTimeout(r, 2500));
  }

  // Tier 3: Playwright public search fallback when Node fetch hits edge WAF / 429
  if (allJobs.length === 0 && unresolvedForPlaywright.length > 0) {
    const pw = await crawlLinkedInWithPlaywright(
      unresolvedForPlaywright,
      location,
      tprSeconds,
      ctx.freshnessHours,
    );
    total += pw.total;
    for (const job of pw.jobs) {
      if (!seenUrls.has(job.url)) {
        seenUrls.add(job.url);
        allJobs.push(job);
      }
    }
    if (allJobs.length === 0 && pw.blockedReason) {
      throw new Error(pw.blockedReason);
    }
  }

  if (allJobs.length === 0 && rateLimited) {
    throw new Error('LinkedIn הגביל זמנית סריקה ציבורית (HTTP 429) — ינסה שוב בסריקה הבאה');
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
        const extApply = extractLinkedInExternalApplyUrl(html);
        if (extApply) {
          job.applyUrl = extApply;
        }
      }
    } catch {
      // keep summary fallback
    }
  }

  return { total, jobs: allJobs };
}
