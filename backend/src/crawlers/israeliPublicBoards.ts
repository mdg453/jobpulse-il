import * as cheerio from 'cheerio';
import { parseHebrewRelativeDate } from './israeliBoards.js';
import {
  extractEmailFromText,
  fetchWithTimeout,
  inferWorkModel,
  isWithinFreshnessWindow,
  USER_AGENT,
  type AdapterContext,
  type RawJob,
} from './types.js';

function pickHebrewQueries(keywords: string[], maxCount: number): string[] {
  const clean = Array.from(new Set(keywords.map((k) => k.trim()).filter(Boolean)));
  const he = clean.filter((k) => /[\u0590-\u05FF]/.test(k));
  const chosen = he.length > 0 ? he.slice(0, maxCount) : clean.slice(0, maxCount);
  return chosen.length > 0 ? chosen : [''];
}

function hasBotBlock(html: string): boolean {
  const lower = html.toLowerCase();
  return (
    lower.includes('cf-turnstile') ||
    lower.includes('checking your browser') ||
    lower.includes('verify you are human') ||
    lower.includes('g-recaptcha') ||
    lower.includes('hcaptcha') ||
    lower.includes('access denied') ||
    lower.includes('request blocked')
  );
}

async function fetchRenderedHtmlBatch(urls: string[]): Promise<Array<{ url: string; html: string; blocked: boolean }>> {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  const results: Array<{ url: string; html: string; blocked: boolean }> = [];

  try {
    const context = await browser.newContext({
      locale: 'he-IL',
      userAgent: USER_AGENT,
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);

    for (const url of urls) {
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 22000 });
        await page.waitForTimeout(2200);
        await page.evaluate(() => window.scrollBy(0, 1200)).catch(() => undefined);
        await page.waitForTimeout(700);
        const html = await page.content();
        results.push({ url, html, blocked: hasBotBlock(html) });
      } catch {
        // skip failed page cleanly
      }
    }
    return results;
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/* ──────────────────────────── AllJobs.co.il ──────────────────────────── */

export function parseAllJobsHtml(html: string, freshnessHours: number): { total: number; jobs: RawJob[] } {
  const $ = cheerio.load(html);
  const cards = $(
    '.open-board, .job-box-container, .job-content-top, [class*="JobList"] article, [class*="job-card"]',
  ).toArray();
  const jobs: RawJob[] = [];
  const seen = new Set<string>();

  for (const el of cards) {
    const node = $(el);
    const linkEl = node
      .find('a[href*="UploadSingle.aspx"], a[href*="/Search/UploadSingle"], .job-content-top-title a, h2 a, h3 a')
      .first();
    const href = linkEl.attr('href') || '';
    const title = linkEl.text().trim() || node.find('.job-content-top-title, h2, h3').first().text().trim();
    if (!title || !href || title.length < 3) continue;

    const url = href.startsWith('http') ? href : `https://www.alljobs.co.il${href.startsWith('/') ? '' : '/'}${href}`;
    if (seen.has(url)) continue;
    seen.add(url);

    const company =
      node.find('.T14, .company-name-link, .job-company, a[href*="Company"]').first().text().trim() ||
      'מעסיק ב-AllJobs';
    const location =
      node.find('.job-content-top-location, .job-location, [class*="location"]').first().text().trim() || 'ישראל';
    const dateText =
      node.find('.job-content-top-date, .job-date, .date, time').first().text().trim() || node.text().slice(0, 220);
    const parsedDate = parseHebrewRelativeDate(dateText);
    if (parsedDate && !isWithinFreshnessWindow(parsedDate.iso, freshnessHours)) continue;

    const desc = node.text().replace(/\s+/g, ' ').trim();
    const idMatch = url.match(/JobID=(\d+)/i) || url.match(/(\d{5,})/);

    jobs.push({
      externalId: idMatch?.[1] || url,
      source: 'AllJobs.co.il',
      atsType: 'alljobs',
      company,
      title,
      location,
      workModel: inferWorkModel(location, desc),
      publishedAt: parsedDate?.iso || new Date().toISOString(),
      isExactTimestamp: parsedDate?.isExact ?? false,
      url,
      applyUrl: url,
      applyEmail: extractEmailFromText(desc),
      description: desc || `${title} — ${company} (${location})`,
    });
  }

  return { total: cards.length || seen.size, jobs };
}

export async function crawlAllJobs(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const queries = pickHebrewQueries(ctx.searchKeywords, 4);
  const allJobs: RawJob[] = [];
  const seenUrls = new Set<string>();
  const fallbackUrls: string[] = [];
  let totalCount = 0;

  for (const kw of queries) {
    for (const pageNum of [1, 2]) {
      const url = `https://www.alljobs.co.il/SearchResultsGuest.aspx?page=${pageNum}&position=&type=&freetxt=${encodeURIComponent(
        kw,
      )}`;
      let gotStatic = false;
      try {
        const res = await fetchWithTimeout(url, { headers: { 'Accept-Language': 'he-IL,he;q=0.9' } });
        if (res.ok) {
          const html = await res.text();
          if (!hasBotBlock(html)) {
            const parsed = parseAllJobsHtml(html, ctx.freshnessHours);
            if (parsed.total > 0) {
              gotStatic = true;
              totalCount += parsed.total;
              for (const j of parsed.jobs) {
                if (!seenUrls.has(j.url)) {
                  seenUrls.add(j.url);
                  allJobs.push(j);
                }
              }
            }
          }
        }
      } catch {
        // fallback below
      }
      if (!gotStatic && pageNum === 1) fallbackUrls.push(url);
    }
  }

  if (allJobs.length === 0 && fallbackUrls.length > 0) {
    const rendered = await fetchRenderedHtmlBatch(fallbackUrls);
    let anyBlocked = false;
    for (const item of rendered) {
      if (item.blocked) {
        anyBlocked = true;
        continue;
      }
      const parsed = parseAllJobsHtml(item.html, ctx.freshnessHours);
      totalCount += parsed.total;
      for (const j of parsed.jobs) {
        if (!seenUrls.has(j.url)) {
          seenUrls.add(j.url);
          allJobs.push(j);
        }
      }
    }
    if (anyBlocked && allJobs.length === 0) {
      throw new Error('AllJobs הגביל סריקה אוטומטית (אימות אנושי) — דילוג בטוח');
    }
  }

  return { total: totalCount, jobs: allJobs };
}

/* ──────────────────────────── JobMaster.co.il ──────────────────────────── */

export function parseJobMasterHtml(html: string, freshnessHours: number): { total: number; jobs: RawJob[] } {
  const $ = cheerio.load(html);
  const cards = $('article.JobItem, .CardStyle, [id^="misra"], .JobItemContainer').toArray();
  const jobs: RawJob[] = [];
  const seen = new Set<string>();

  for (const el of cards) {
    const node = $(el);
    const titleEl = node.find('a.CardHeader, h2 a, h3 a, a[href*="checknum.asp"], a[href*="/jobs/"]').first();
    const href = titleEl.attr('href') || '';
    const title = titleEl.text().trim() || node.find('.CardHeader, h2, h3').first().text().trim();
    if (!title || !href || title.length < 3) continue;

    const url = href.startsWith('http') ? href : `https://www.jobmaster.co.il${href.startsWith('/') ? '' : '/'}${href}`;
    if (seen.has(url)) continue;
    seen.add(url);

    const company =
      node.find('.CompanyNameLink, .byCompanyName, .company-name, [class*="CompanyName"]').first().text().trim() ||
      'מעסיק ב-JobMaster';
    const location =
      node.find('.jobLocation, .CardLocation, [class*="Location"]').first().text().trim() || 'ישראל';
    const dateText = node.find('.jobDate, .CardDate, .date, time').first().text().trim() || node.text().slice(0, 220);
    const parsedDate = parseHebrewRelativeDate(dateText);
    if (parsedDate && !isWithinFreshnessWindow(parsedDate.iso, freshnessHours)) continue;

    const desc = node.text().replace(/\s+/g, ' ').trim();
    const idMatch = url.match(/key=(\d+)/i) || url.match(/(\d{5,})/);

    jobs.push({
      externalId: idMatch?.[1] || url,
      source: 'JobMaster.co.il',
      atsType: 'jobmaster',
      company,
      title,
      location,
      workModel: inferWorkModel(location, desc),
      publishedAt: parsedDate?.iso || new Date().toISOString(),
      isExactTimestamp: parsedDate?.isExact ?? false,
      url,
      applyUrl: url,
      applyEmail: extractEmailFromText(desc),
      description: desc || `${title} — ${company} (${location})`,
    });
  }

  return { total: cards.length || seen.size, jobs };
}

export async function crawlJobMaster(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const queries = pickHebrewQueries(ctx.searchKeywords, 4);
  const allJobs: RawJob[] = [];
  const seenUrls = new Set<string>();
  const fallbackUrls: string[] = [];
  let totalCount = 0;

  for (const kw of queries) {
    for (const pageNum of [1, 2]) {
      const url = kw
        ? `https://www.jobmaster.co.il/jobs/?q=${encodeURIComponent(kw)}&currPage=${pageNum}`
        : `https://www.jobmaster.co.il/jobs/?currPage=${pageNum}`;
      let gotStatic = false;
      try {
        const res = await fetchWithTimeout(url, { headers: { 'Accept-Language': 'he-IL,he;q=0.9' } });
        if (res.ok) {
          const html = await res.text();
          if (!hasBotBlock(html)) {
            const parsed = parseJobMasterHtml(html, ctx.freshnessHours);
            if (parsed.total > 0) {
              gotStatic = true;
              totalCount += parsed.total;
              for (const j of parsed.jobs) {
                if (!seenUrls.has(j.url)) {
                  seenUrls.add(j.url);
                  allJobs.push(j);
                }
              }
            }
          }
        }
      } catch {
        // fallback below
      }
      if (!gotStatic && pageNum === 1) fallbackUrls.push(url);
    }
  }

  if (allJobs.length === 0 && fallbackUrls.length > 0) {
    const rendered = await fetchRenderedHtmlBatch(fallbackUrls);
    let anyBlocked = false;
    for (const item of rendered) {
      if (item.blocked) {
        anyBlocked = true;
        continue;
      }
      const parsed = parseJobMasterHtml(item.html, ctx.freshnessHours);
      totalCount += parsed.total;
      for (const j of parsed.jobs) {
        if (!seenUrls.has(j.url)) {
          seenUrls.add(j.url);
          allJobs.push(j);
        }
      }
    }
    if (anyBlocked && allJobs.length === 0) {
      throw new Error('JobMaster הגביל סריקה אוטומטית (אימות אנושי) — דילוג בטוח');
    }
  }

  return { total: totalCount, jobs: allJobs };
}

/* ──────────────────────────── Shatil.org.il (שתיל) ──────────────────────────── */

export function parseShatilHtml(html: string, freshnessHours: number): { total: number; jobs: RawJob[] } {
  const $ = cheerio.load(html);
  const cards = $('.views-row, article.node--type-job, article.job, .modaot-item, li.job-item').toArray();
  const jobs: RawJob[] = [];
  const seen = new Set<string>();

  const collectFromNode = (node: cheerio.Cheerio<any>) => {
    const linkEl = node.find('h2 a, h3 a, .views-field-title a, a[href*="/modaot/"]').first();
    const href = linkEl.attr('href') || '';
    const title = linkEl.text().trim() || node.find('h2, h3, .views-field-title').first().text().trim();
    if (!title || !href || title.length < 3 || href.endsWith('/modaot') || href.endsWith('/modaot/')) return;

    const url = href.startsWith('http') ? href : `https://www.shatil.org.il${href.startsWith('/') ? '' : '/'}${href}`;
    if (seen.has(url)) return;
    seen.add(url);

    const company =
      node.find('.views-field-field-organization, .organization, .org-name').first().text().trim() || 'עמותה / ארגון בשתיל';
    const location =
      node.find('.views-field-field-area, .views-field-field-region, .area, .location').first().text().trim() || 'ישראל';
    const dateText =
      node.find('.views-field-created, .date, time').first().text().trim() || node.text().slice(0, 200);
    const parsedDate = parseHebrewRelativeDate(dateText);
    if (parsedDate && !isWithinFreshnessWindow(parsedDate.iso, freshnessHours)) return;

    const desc = node.text().replace(/\s+/g, ' ').trim();
    jobs.push({
      externalId: url,
      source: 'Shatil.org.il (שתיל)',
      atsType: 'shatil',
      company,
      title,
      location,
      workModel: inferWorkModel(location, desc),
      publishedAt: parsedDate?.iso || new Date().toISOString(),
      isExactTimestamp: parsedDate?.isExact ?? false,
      url,
      applyUrl: url,
      applyEmail: extractEmailFromText(desc),
      description: desc || `${title} — ${company} (${location})`,
    });
  };

  for (const el of cards) collectFromNode($(el));

  // Generic anchor fallback if Shatil markup uses plain links under /modaot/
  if (jobs.length === 0) {
    $('a[href*="/modaot/"]').each((_, el) => {
      const a = $(el);
      const href = a.attr('href') || '';
      const title = a.text().replace(/\s+/g, ' ').trim();
      if (!href || title.length < 5 || href.includes('?page=')) return;
      const url = href.startsWith('http') ? href : `https://www.shatil.org.il${href.startsWith('/') ? '' : '/'}${href}`;
      if (seen.has(url)) return;
      seen.add(url);
      const parentText = a.parent().text().replace(/\s+/g, ' ').trim();
      jobs.push({
        externalId: url,
        source: 'Shatil.org.il (שתיל)',
        atsType: 'shatil',
        company: 'ארגון חברתי / ציבורי (שתיל)',
        title,
        location: 'ישראל',
        workModel: inferWorkModel('', parentText),
        publishedAt: new Date().toISOString(),
        isExactTimestamp: false,
        url,
        applyUrl: url,
        description: parentText || title,
      });
    });
  }

  return { total: cards.length || seen.size, jobs };
}

export async function crawlShatil(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const queries = pickHebrewQueries(ctx.searchKeywords, 3);
  const urls = [
    'https://www.shatil.org.il/modaot',
    'https://www.shatil.org.il/modaot?page=1',
    ...queries.filter(Boolean).map((q) => `https://www.shatil.org.il/modaot?search=${encodeURIComponent(q)}`),
  ];

  const allJobs: RawJob[] = [];
  const seenUrls = new Set<string>();
  const fallbackUrls: string[] = [];
  let totalCount = 0;

  for (const url of urls) {
    let gotStatic = false;
    try {
      const res = await fetchWithTimeout(url, { headers: { 'Accept-Language': 'he-IL,he;q=0.9' } });
      if (res.ok) {
        const html = await res.text();
        if (!hasBotBlock(html)) {
          const parsed = parseShatilHtml(html, ctx.freshnessHours);
          if (parsed.jobs.length > 0) {
            gotStatic = true;
            totalCount += parsed.total;
            for (const j of parsed.jobs) {
              if (!seenUrls.has(j.url)) {
                seenUrls.add(j.url);
                allJobs.push(j);
              }
            }
          }
        }
      }
    } catch {
      // fallback below
    }
    if (!gotStatic) fallbackUrls.push(url);
  }

  if (allJobs.length === 0 && fallbackUrls.length > 0) {
    const rendered = await fetchRenderedHtmlBatch(fallbackUrls.slice(0, 3));
    for (const item of rendered) {
      if (item.blocked) continue;
      const parsed = parseShatilHtml(item.html, ctx.freshnessHours);
      totalCount += parsed.total;
      for (const j of parsed.jobs) {
        if (!seenUrls.has(j.url)) {
          seenUrls.add(j.url);
          allJobs.push(j);
        }
      }
    }
  }

  return { total: totalCount, jobs: allJobs };
}

/* ──────────────────────────── JobNet.co.il ──────────────────────────── */

export function parseJobNetHtml(html: string, freshnessHours: number): { total: number; jobs: RawJob[] } {
  const $ = cheerio.load(html);
  const cards = $('.job-item, .jobItem, .jobRow, .result-item, article[class*="job"], a[href*="jobid="]').toArray();
  const jobs: RawJob[] = [];
  const seen = new Set<string>();

  for (const el of cards) {
    const node = $(el);
    const isAnchor = node.is('a');
    const linkEl = isAnchor ? node : node.find('h2 a, h3 a, .jobTitle a, a[href*="jobid="], a[href*="/jobs/"]').first();
    const href = linkEl.attr('href') || '';
    const title = linkEl.text().trim() || node.find('h2, h3, .jobTitle').first().text().trim();
    if (!title || !href || title.length < 3) continue;

    const url = href.startsWith('http') ? href : `https://www.jobnet.co.il${href.startsWith('/') ? '' : '/'}${href}`;
    if (seen.has(url)) continue;
    seen.add(url);

    const container = isAnchor ? node.parent() : node;
    const company = container.find('.companyName, .company, [class*="company"]').first().text().trim() || 'מעסיק ב-JobNet';
    const location = container.find('.location, .area, [class*="location"]').first().text().trim() || 'ישראל';
    const dateText = container.find('.date, .jobDate, time').first().text().trim() || container.text().slice(0, 200);
    const parsedDate = parseHebrewRelativeDate(dateText);
    if (parsedDate && !isWithinFreshnessWindow(parsedDate.iso, freshnessHours)) continue;

    const desc = container.text().replace(/\s+/g, ' ').trim();
    jobs.push({
      externalId: url,
      source: 'JobNet.co.il',
      atsType: 'jobnet',
      company,
      title,
      location,
      workModel: inferWorkModel(location, desc),
      publishedAt: parsedDate?.iso || new Date().toISOString(),
      isExactTimestamp: parsedDate?.isExact ?? false,
      url,
      applyUrl: url,
      applyEmail: extractEmailFromText(desc),
      description: desc || `${title} — ${company} (${location})`,
    });
  }

  return { total: cards.length || seen.size, jobs };
}

export async function crawlJobNet(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const queries = pickHebrewQueries(ctx.searchKeywords, 3);
  const allJobs: RawJob[] = [];
  const seenUrls = new Set<string>();
  const fallbackUrls: string[] = [];
  let totalCount = 0;

  for (const kw of queries) {
    const candidates = kw
      ? [
          `https://www.jobnet.co.il/jobs?keywords=${encodeURIComponent(kw)}`,
          `https://www.jobnet.co.il/positionresults.aspx?keywords=${encodeURIComponent(kw)}`,
        ]
      : ['https://www.jobnet.co.il/jobs'];

    let gotStatic = false;
    for (const url of candidates) {
      try {
        const res = await fetchWithTimeout(url, { headers: { 'Accept-Language': 'he-IL,he;q=0.9' } });
        if (!res.ok) continue;
        const html = await res.text();
        if (hasBotBlock(html)) continue;
        const parsed = parseJobNetHtml(html, ctx.freshnessHours);
        if (parsed.jobs.length > 0) {
          gotStatic = true;
          totalCount += parsed.total;
          for (const j of parsed.jobs) {
            if (!seenUrls.has(j.url)) {
              seenUrls.add(j.url);
              allJobs.push(j);
            }
          }
          break;
        }
      } catch {
        // try next
      }
    }
    if (!gotStatic) fallbackUrls.push(candidates[0]);
  }

  if (allJobs.length === 0 && fallbackUrls.length > 0) {
    const rendered = await fetchRenderedHtmlBatch(fallbackUrls);
    for (const item of rendered) {
      if (item.blocked) continue;
      const parsed = parseJobNetHtml(item.html, ctx.freshnessHours);
      totalCount += parsed.total;
      for (const j of parsed.jobs) {
        if (!seenUrls.has(j.url)) {
          seenUrls.add(j.url);
          allJobs.push(j);
        }
      }
    }
  }

  return { total: totalCount, jobs: allJobs };
}

/* ──────────────────────────── Gov.il (מכרזי שירות המדינה + שירות התעסוקה) ──────────────────────────── */

export interface GovCscItem {
  Title?: string;
  UrlName?: string;
  PublishDate?: string;
  Data?: Record<string, unknown>;
}

export function parseGovCscItems(items: GovCscItem[], freshnessHours: number): { total: number; jobs: RawJob[] } {
  const jobs: RawJob[] = [];
  for (const item of items) {
    const d = item.Data || {};
    const title = String(item.Title || d.Title || d.TenderName || d.MisraName || '').trim();
    if (!title) continue;
    const pubRaw = String(item.PublishDate || d.PublishDate || d.UpdateDate || d.StartDate || '').trim();
    const parsedTs = pubRaw ? Date.parse(pubRaw) : NaN;
    const publishedAt = !Number.isNaN(parsedTs) ? new Date(parsedTs).toISOString() : new Date().toISOString();
    if (!Number.isNaN(parsedTs) && !isWithinFreshnessWindow(publishedAt, Math.max(freshnessHours, 48))) continue;

    const ministry = String(d.OfficeName || d.MinistryName || d.Unit || 'שירות המדינה').trim();
    const location = String(d.City || d.Location || d.District || 'ישראל').trim();
    const tenderNum = String(d.TenderNumber || d.MisraNumber || item.UrlName || '').trim();
    const url = item.UrlName
      ? `https://www.gov.il/he/departments/dynamiccollectors/tenders-csc?skip=0#${encodeURIComponent(item.UrlName)}`
      : 'https://www.gov.il/he/departments/dynamiccollectors/tenders-csc';

    const details = Object.entries(d)
      .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
      .map(([k, v]) => `${k}: ${String(v)}`)
      .join(' | ');

    jobs.push({
      externalId: tenderNum || title,
      source: 'נציבות שירות המדינה (Gov.il)',
      atsType: 'gov_il',
      company: ministry,
      title,
      location,
      workModel: 'onsite',
      publishedAt,
      isExactTimestamp: !Number.isNaN(parsedTs),
      url,
      applyUrl: url,
      description: `${title} — ${ministry} (${location}). ${details.slice(0, 1200)}`,
    });
  }
  return { total: items.length, jobs };
}

async function crawlGovCsc(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  // Primary: Gov.il DynamicCollector JSON API
  try {
    const apiUrl =
      'https://www.gov.il/he/api/DynamicCollector?DynamicTemplateID=875c1d05-8754-4a57-a96a-242b7c32cb67&QueryFilters=%7B%7D&From=0&Quantity=60';
    const res = await fetchWithTimeout(apiUrl, { headers: { Accept: 'application/json' } });
    if (res.ok) {
      const json = (await res.json()) as { Results?: GovCscItem[] };
      if (Array.isArray(json.Results) && json.Results.length > 0) {
        return parseGovCscItems(json.Results, ctx.freshnessHours);
      }
    }
  } catch {
    // fallback to Playwright on dynamiccollectors page
  }

  const rendered = await fetchRenderedHtmlBatch(['https://www.gov.il/he/departments/dynamiccollectors/tenders-csc']);
  const page = rendered[0];
  if (!page || page.blocked) {
    return { total: 0, jobs: [] };
  }

  const $ = cheerio.load(page.html);
  const jobs: RawJob[] = [];
  const seen = new Set<string>();
  $('a[href*="tenders"], .dynamic-collector-item, tr, article').each((_, el) => {
    const node = $(el);
    const title = node.find('h2, h3, a, td').first().text().replace(/\s+/g, ' ').trim();
    const href = node.is('a') ? node.attr('href') || '' : node.find('a').first().attr('href') || '';
    if (!title || title.length < 6 || seen.has(title)) return;
    seen.add(title);
    const url = href
      ? href.startsWith('http')
        ? href
        : `https://www.gov.il${href.startsWith('/') ? '' : '/'}${href}`
      : 'https://www.gov.il/he/departments/dynamiccollectors/tenders-csc';
    jobs.push({
      externalId: url + '|' + title.slice(0, 40),
      source: 'נציבות שירות המדינה (Gov.il)',
      atsType: 'gov_il',
      company: 'נציבות שירות המדינה',
      title,
      location: 'ישראל',
      workModel: 'onsite',
      publishedAt: new Date().toISOString(),
      isExactTimestamp: false,
      url,
      applyUrl: url,
      description: node.text().replace(/\s+/g, ' ').trim(),
    });
  });
  return { total: jobs.length, jobs: jobs.slice(0, 50) };
}

async function crawlTaasuka(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const queries = pickHebrewQueries(ctx.searchKeywords, 2);
  const urls = queries.map((q) =>
    q
      ? `https://www.taasuka.gov.il/he/Applicants/Pages/JobSearch.aspx?q=${encodeURIComponent(q)}`
      : 'https://www.taasuka.gov.il/he/Applicants/Pages/JobSearch.aspx',
  );
  const rendered = await fetchRenderedHtmlBatch(urls);
  const jobs: RawJob[] = [];
  const seen = new Set<string>();

  for (const item of rendered) {
    if (item.blocked) continue;
    const $ = cheerio.load(item.html);
    $('a[href*="JobDetails"], a[href*="misra"], .job-item, .job-row').each((_, el) => {
      const node = $(el);
      const isA = node.is('a');
      const link = isA ? node : node.find('a').first();
      const href = link.attr('href') || '';
      const title = link.text().replace(/\s+/g, ' ').trim() || node.find('h2, h3').first().text().trim();
      if (!title || title.length < 4 || !href) return;
      const url = href.startsWith('http') ? href : `https://www.taasuka.gov.il${href.startsWith('/') ? '' : '/'}${href}`;
      if (seen.has(url)) return;
      seen.add(url);
      jobs.push({
        externalId: url,
        source: 'שירות התעסוקה (Taasuka.gov.il)',
        atsType: 'gov_il',
        company: 'מעסיק בשירות התעסוקה',
        title,
        location: 'ישראל',
        workModel: inferWorkModel('', node.text()),
        publishedAt: new Date().toISOString(),
        isExactTimestamp: false,
        url,
        applyUrl: url,
        description: node.text().replace(/\s+/g, ' ').trim() || title,
      });
    });
  }

  return { total: jobs.length, jobs };
}

export async function crawlGovIl(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  if (ctx.source.identifier === 'taasuka') {
    return crawlTaasuka(ctx);
  }
  return crawlGovCsc(ctx);
}
