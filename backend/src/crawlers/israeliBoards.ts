import * as cheerio from 'cheerio';
import { crawlCareerPageWithPlaywright } from './careerSitePlaywright.js';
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

export function parseHebrewRelativeDate(text: string, nowMs = Date.now()): { iso: string; isExact: boolean } | null {
  const clean = text.trim();
  if (!clean) return null;

  if (clean.includes('עכשיו') || clean.includes('היום') || clean.includes('בדקות')) {
    return { iso: new Date(nowMs - 30 * 60 * 1000).toISOString(), isExact: true };
  }
  const minMatch = clean.match(/לפני\s+(\d+)\s+דק/);
  if (minMatch) {
    return { iso: new Date(nowMs - Number(minMatch[1]) * 60 * 1000).toISOString(), isExact: true };
  }
  const hourMatch = clean.match(/לפני\s+(\d+)\s+שע/);
  if (hourMatch) {
    return { iso: new Date(nowMs - Number(hourMatch[1]) * 3600 * 1000).toISOString(), isExact: true };
  }
  if (clean.includes('שעה')) {
    return { iso: new Date(nowMs - 3600 * 1000).toISOString(), isExact: true };
  }
  if (clean.includes('אתמול') || clean.includes('לפני יום')) {
    return { iso: new Date(nowMs - 24 * 3600 * 1000).toISOString(), isExact: false };
  }
  if (clean.includes('יומיים')) {
    return { iso: new Date(nowMs - 48 * 3600 * 1000).toISOString(), isExact: false };
  }
  if (clean.includes('לפני שבוע')) {
    return { iso: new Date(nowMs - 7 * 24 * 3600 * 1000).toISOString(), isExact: false };
  }
  const dayMatch = clean.match(/לפני\s+(\d+)\s+ימ/);
  if (dayMatch) {
    return { iso: new Date(nowMs - Number(dayMatch[1]) * 24 * 3600 * 1000).toISOString(), isExact: true };
  }

  const dateMatch = clean.match(/(\d{1,2})[./](\d{1,2})[./](\d{2,4})/);
  if (dateMatch) {
    const day = Number(dateMatch[1]);
    const month = Number(dateMatch[2]) - 1;
    let year = Number(dateMatch[3]);
    if (year < 100) year += 2000;
    const d = new Date(year, month, day);
    return { iso: d.toISOString(), isExact: false };
  }
  return null;
}

export function parseDrushimHtml(html: string, freshnessHours: number): { total: number; jobs: RawJob[] } {
  const $ = cheerio.load(html);
  const items = $('.job-item, .job-item-main, [data-job-id], article.job').toArray();
  const jobs: RawJob[] = [];

  for (const el of items) {
    const node = $(el);
    const titleEl = node.find('h2 a, h3 a, .job-title a, a[href*="/job/"]').first();
    const title = titleEl.text().trim() || node.find('h2, h3, .job-title').first().text().trim();
    const href = titleEl.attr('href') || '';
    if (!title || !href) continue;

    const url = href.startsWith('http') ? href : `https://www.drushim.co.il${href.startsWith('/') ? '' : '/'}${href}`;
    const company = node.find('.company-name, .job-company, .employer-name').first().text().trim() || 'מעסיק בדרושים';
    const location = node.find('.job-location, .location').first().text().trim() || 'ישראל';
    const dateText = node.find('.job-date, .date, time').first().text().trim() || node.text();
    const parsedDate = parseHebrewRelativeDate(dateText);

    if (parsedDate && !isWithinFreshnessWindow(parsedDate.iso, freshnessHours)) continue;

    const desc = node.text().replace(/\s+/g, ' ').trim();
    const idMatch = url.match(/\/job\/(\d+)/);

    jobs.push({
      externalId: idMatch?.[1] || url,
      source: 'Drushim.co.il',
      atsType: 'drushim',
      company,
      title,
      location,
      workModel: inferWorkModel(location, desc),
      publishedAt: parsedDate?.iso || new Date().toISOString(),
      isExactTimestamp: parsedDate?.isExact ?? false,
      url,
      applyUrl: url,
      applyEmail: extractEmailFromText(desc),
      description: desc,
    });
  }

  return { total: items.length, jobs };
}

async function crawlDrushimWithPlaywright(queries: string[], freshnessHours: number): Promise<{ total: number; jobs: RawJob[] }> {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  const listQueries = queries.length > 0 ? queries : [''];
  const allJobs: RawJob[] = [];
  const seenUrls = new Set<string>();
  let totalCards = 0;

  try {
    const context = await browser.newContext({
      locale: 'he-IL',
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(14000);
    const deadline = Date.now() + 68_000;

    for (const kwRaw of listQueries) {
      if (Date.now() > deadline) break;
      const kw = kwRaw.trim();
      const targetUrl = kw
        ? `https://www.drushim.co.il/jobs/search/${encodeURIComponent(kw)}/`
        : 'https://www.drushim.co.il/jobs/';

      try {
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 16000 });
        await page.waitForTimeout(1200);

        // Scroll 2 times and click visible "טען עוד" / "הצג עוד" buttons up to 2 times to load more cards
        for (let s = 0; s < 2; s++) {
          await page.evaluate(() => window.scrollBy(0, 1400));
          await page.waitForTimeout(500);
        }
        for (let clickRound = 0; clickRound < 2; clickRound++) {
          if (Date.now() > deadline) break;
          const clicked = await page
            .evaluate(() => {
              const btns = Array.from(document.querySelectorAll('button, a.btn, [role="button"]'));
              const target = btns.find((b) => {
                const txt = (b.textContent || '').trim();
                return (
                  txt.includes('טען עוד') ||
                  txt.includes('הצג עוד') ||
                  txt.includes('עוד משרות') ||
                  txt === 'עוד'
                );
              }) as HTMLElement | undefined;
              if (target) {
                target.click();
                return true;
              }
              return false;
            })
            .catch(() => false);
          if (!clicked) break;
          await page.waitForTimeout(900);
          await page.evaluate(() => window.scrollBy(0, 1400)).catch(() => undefined);
          await page.waitForTimeout(400);
        }

        const html = await page.content();
        const lowerHtml = html.toLowerCase();
        if (
          lowerHtml.includes('cf-turnstile') ||
          lowerHtml.includes('checking your browser') ||
          lowerHtml.includes('verify you are human') ||
          lowerHtml.includes('g-recaptcha') ||
          lowerHtml.includes('access denied')
        ) {
          if (allJobs.length > 0) break;
          throw new Error('Drushim חסם גישה אוטומטית (אימות אנושי / הגנת בוטים) — דילוג בטוח');
        }

        const parsedHtml = parseDrushimHtml(html, freshnessHours);
        if (parsedHtml.jobs.length > 0) {
          totalCards += parsedHtml.total;
          for (const j of parsedHtml.jobs) {
            if (!seenUrls.has(j.url)) {
              seenUrls.add(j.url);
              allJobs.push(j);
            }
          }
          continue;
        }

        // Generic card extraction for dynamic Drushim Vuetify/SPA markup
        const cards = await page.evaluate(() => {
          const anchors = Array.from(document.querySelectorAll('a[href*="/job/"]'));
          const seen = new Set<string>();
          const out: Array<{ href: string; title: string; company: string; location: string; cardText: string }> = [];
          const ctaNoise = new Set(['פרטי המשרה', 'הגשת מועמדות', 'שלח/י באתר החברה', 'שיתוף', 'עוד']);

          for (const a of anchors) {
            const href = (a as HTMLAnchorElement).href || '';
            if (!href || seen.has(href)) continue;
            seen.add(href);

            const container = a.closest('.job-item, .job-item-main, article, .v-card, li') || a.parentElement;
            const headingEl = container?.querySelector(
              'h1, h2, h3, h4, .job-title, .job-url, [class*="job-title"], .display-22, .display-18',
            );
            const companyEl = container?.querySelector(
              '[class*="company"], .employer-name, a[href*="/company/"], .display-16',
            );
            const locationEl = container?.querySelector('[class*="location"], [class*="area"]');

            const linkText = (a.textContent || '').replace(/\s+/g, ' ').trim();
            let title = (headingEl?.textContent || '').replace(/\s+/g, ' ').trim();
            if (!title && linkText && !ctaNoise.has(linkText)) {
              title = linkText;
            }

            const innerLines = ((container as HTMLElement | null)?.innerText || '')
              .split('\n')
              .map((l) => l.replace(/\s+/g, ' ').trim())
              .filter((l) => l.length > 1 && !ctaNoise.has(l));

            if (!title) {
              title = innerLines.find((l) => l.length >= 4 && !/^לפני\s/.test(l)) || linkText;
            }

            const company =
              (companyEl?.textContent || '').replace(/\s+/g, ' ').trim() ||
              innerLines.find((l) => l !== title && l.length >= 2 && l.length <= 50 && !/^לפני\s/.test(l)) ||
              'מעסיק בדרושים';
            const location = (locationEl?.textContent || '').replace(/\s+/g, ' ').trim() || 'ישראל';
            const cardText = (container?.textContent || title).replace(/\s+/g, ' ').trim();

            if (title.length >= 3 && !ctaNoise.has(title)) {
              out.push({ href, title, company, location, cardText });
            }
          }
          return out.slice(0, 100);
        });

        totalCards += cards.length;
        for (const c of cards) {
          if (seenUrls.has(c.href)) continue;
          const parsedDate = parseHebrewRelativeDate(c.cardText);
          if (parsedDate && !isWithinFreshnessWindow(parsedDate.iso, freshnessHours)) continue;
          seenUrls.add(c.href);
          const idMatch = c.href.match(/\/job\/(\d+)/);
          allJobs.push({
            externalId: idMatch?.[1] || c.href,
            source: 'Drushim.co.il',
            atsType: 'drushim',
            company: c.company || 'מעסיק בדרושים',
            title: c.title,
            location: c.location || 'ישראל',
            workModel: inferWorkModel(c.location || 'ישראל', c.cardText),
            publishedAt: parsedDate?.iso || new Date().toISOString(),
            isExactTimestamp: parsedDate?.isExact ?? false,
            url: c.href,
            applyUrl: c.href,
            applyEmail: extractEmailFromText(c.cardText),
            description: c.cardText,
          });
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes('אימות אנושי') && allJobs.length === 0) {
          throw err;
        }
      }
    }
    return { total: totalCards, jobs: allJobs };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

export async function crawlDrushim(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const heKeywords = ctx.searchKeywords.filter((k) => /[\u0590-\u05FF]/.test(k)).slice(0, 5);
  const queries = heKeywords.length > 0 ? heKeywords : [ctx.searchKeywords[0] || ''].filter(Boolean);
  if (queries.length === 0) queries.push('');

  const allJobs: RawJob[] = [];
  const seenUrls = new Set<string>();
  let totalCount = 0;
  let lastStatus = 0;
  let unresolvedForPlaywright: string[] = [];

  // Single quick static probe on the first query; if Drushim requires JS (CSR), jump straight to Playwright without wasting 30+s on static retries
  let staticSupported = false;
  const firstKw = queries[0]?.trim() || '';
  const probeUrl = firstKw
    ? `https://www.drushim.co.il/jobs/search/${encodeURIComponent(firstKw)}/`
    : 'https://www.drushim.co.il/jobs/';
  try {
    const probeRes = await fetchWithTimeout(probeUrl, {}, 5000);
    lastStatus = probeRes.status;
    if (probeRes.ok) {
      const probeHtml = await probeRes.text();
      const parsed = parseDrushimHtml(probeHtml, ctx.freshnessHours);
      if (parsed.total > 0) {
        staticSupported = true;
        totalCount += parsed.total;
        for (const j of parsed.jobs) {
          if (!seenUrls.has(j.url)) {
            seenUrls.add(j.url);
            allJobs.push(j);
          }
        }
      }
    }
  } catch {
    // proceed to Playwright
  }

  if (staticSupported) {
    for (const kwRaw of queries.slice(1)) {
      const kw = kwRaw.trim();
      const url = kw
        ? `https://www.drushim.co.il/jobs/search/${encodeURIComponent(kw)}/`
        : 'https://www.drushim.co.il/jobs/';
      try {
        const res = await fetchWithTimeout(url, {}, 6000);
        lastStatus = res.status;
        if (!res.ok) {
          unresolvedForPlaywright.push(kw);
          continue;
        }
        const html = await res.text();
        const parsed = parseDrushimHtml(html, ctx.freshnessHours);
        if (parsed.total > 0) {
          totalCount += parsed.total;
          for (const j of parsed.jobs) {
            if (!seenUrls.has(j.url)) {
              seenUrls.add(j.url);
              allJobs.push(j);
            }
          }
        } else {
          unresolvedForPlaywright.push(kw);
        }
      } catch {
        unresolvedForPlaywright.push(kw);
      }
    }
  } else {
    unresolvedForPlaywright = queries.map((q) => q.trim());
  }

  if (unresolvedForPlaywright.length > 0) {
    const pw = await crawlDrushimWithPlaywright(unresolvedForPlaywright, ctx.freshnessHours);
    totalCount += pw.total;
    for (const j of pw.jobs) {
      if (!seenUrls.has(j.url)) {
        seenUrls.add(j.url);
        allJobs.push(j);
      }
    }
  }

  if (totalCount > 0 || allJobs.length > 0) {
    return { total: totalCount, jobs: allJobs };
  }

  throw new Error(
    `Drushim HTTP ${lastStatus || 'n/a'} — מבנה האתר השתנה או שהוא חוסם סריקה אוטומטית (האתר נטען ב-JavaScript)`,
  );
}

export async function crawlSecretTelAviv(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const wpEndpoint = 'https://jobs.secrettelaviv.com/wp-json/wp/v2/job-listings?per_page=40';
  const res = await fetchWithTimeout(wpEndpoint);
  if (res.ok) {
    const items = (await res.json()) as Array<{
      id: number;
      date_gmt?: string;
      date?: string;
      link: string;
      title?: { rendered?: string };
      content?: { rendered?: string };
    }>;
    if (Array.isArray(items)) {
      const jobs: RawJob[] = [];
      for (const item of items) {
        const pub = item.date_gmt ? `${item.date_gmt}Z` : item.date || '';
        if (!pub || !isWithinFreshnessWindow(pub, ctx.freshnessHours)) continue;
        const title = stripHtml(item.title?.rendered || '');
        const desc = stripHtml(item.content?.rendered || '');
        jobs.push({
          externalId: String(item.id),
          source: 'Secret Tel Aviv',
          atsType: 'secret_tel_aviv',
          company: 'Secret Tel Aviv Listing',
          title,
          location: 'Tel Aviv / Israel',
          workModel: inferWorkModel('Tel Aviv', desc),
          publishedAt: new Date(pub).toISOString(),
          isExactTimestamp: true,
          url: item.link,
          applyUrl: item.link,
          applyEmail: extractEmailFromText(desc),
          description: desc || title,
        });
      }
      return { total: items.length, jobs };
    }
  }

  // HTML fallback
  const htmlRes = await fetchWithTimeout(ctx.source.url);
  if (!htmlRes.ok) throw new Error(`Secret Tel Aviv HTTP ${htmlRes.status}`);
  const html = await htmlRes.text();
  const $ = cheerio.load(html);
  const jobs: RawJob[] = [];
  $('li.job_listing, article.job_listing').each((_, el) => {
    const node = $(el);
    const title = node.find('h3, .position h3').first().text().trim();
    const company = node.find('.company strong').first().text().trim() || 'Tel Aviv Tech';
    const location = node.find('.location').first().text().trim() || 'Tel Aviv';
    const href = node.find('a').first().attr('href') || '';
    const dt = node.find('time').first().attr('datetime') || '';
    if (!title || !href) return;
    if (dt && !isWithinFreshnessWindow(dt, Math.max(ctx.freshnessHours, 30))) return;
    jobs.push({
      externalId: href,
      source: 'Secret Tel Aviv',
      atsType: 'secret_tel_aviv',
      company,
      title,
      location,
      workModel: inferWorkModel(location, title),
      publishedAt: dt ? new Date(dt).toISOString() : new Date().toISOString(),
      isExactTimestamp: Boolean(dt),
      url: href,
      applyUrl: href,
      description: `${title} at ${company} (${location})`,
    });
  });
  return { total: jobs.length, jobs };
}

export async function crawlRemotive(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  const enKw = ctx.searchKeywords.find((k) => !/[\u0590-\u05FF]/.test(k)) || '';
  const kw = enKw.trim();
  const endpoint = kw
    ? `https://remotive.com/api/remote-jobs?search=${encodeURIComponent(kw)}&limit=50`
    : 'https://remotive.com/api/remote-jobs?limit=50';
  const res = await fetchWithTimeout(endpoint);
  if (!res.ok) throw new Error(`Remotive HTTP ${res.status}`);
  const json = (await res.json()) as {
    jobs?: Array<{
      id: number;
      url: string;
      title: string;
      company_name: string;
      publication_date: string;
      candidate_required_location: string;
      description: string;
    }>;
  };
  const list = json.jobs || [];
  const jobs: RawJob[] = [];
  for (const j of list) {
    if (!j.publication_date || !isWithinFreshnessWindow(j.publication_date, ctx.freshnessHours)) continue;
    const loc = j.candidate_required_location || 'Worldwide';
    const desc = stripHtml(j.description || '');
    if (!matchesIsraelOrRemote(loc, desc, ctx.includeRemoteGlobal)) continue;

    jobs.push({
      externalId: String(j.id),
      source: 'Remotive Remote',
      atsType: 'remotive',
      company: j.company_name,
      title: j.title,
      location: loc,
      workModel: 'remote',
      publishedAt: new Date(j.publication_date).toISOString(),
      isExactTimestamp: true,
      url: j.url,
      applyUrl: j.url,
      applyEmail: extractEmailFromText(desc),
      description: desc,
    });
  }
  return { total: list.length, jobs };
}

export async function crawlCustomCareerUrl(ctx: AdapterContext): Promise<{ total: number; jobs: RawJob[] }> {
  let staticJobs: RawJob[] = [];
  try {
    const res = await fetchWithTimeout(ctx.source.url);
    if (res.ok) {
      const html = await res.text();
      const $ = cheerio.load(html);
      const seen = new Set<string>();

      $('a[href]').each((_, el) => {
        const href = $(el).attr('href') || '';
        const text = $(el).text().replace(/\s+/g, ' ').trim();
        const lowerHref = href.toLowerCase();
        const lowerText = text.toLowerCase();
        const isNavNoise =
          lowerText === 'careers' ||
          lowerText === 'jobs' ||
          lowerText === 'join us' ||
          lowerText === 'open positions' ||
          lowerText === 'learn more' ||
          lowerText === 'apply' ||
          lowerText === 'apply now' ||
          lowerText === 'read more' ||
          lowerText === 'see all jobs' ||
          lowerText === 'view all';
        const looksLikeJob =
          !isNavNoise &&
          (lowerHref.includes('job') ||
            lowerHref.includes('career') ||
            lowerHref.includes('position') ||
            lowerHref.includes('opening') ||
            lowerHref.includes('role')) &&
          text.length >= 4 &&
          text.length <= 95;
        if (!looksLikeJob) return;

        let fullUrl = href;
        try {
          fullUrl = new URL(href, ctx.source.url).toString();
        } catch {
          return;
        }
        if (seen.has(fullUrl)) return;
        seen.add(fullUrl);

        staticJobs.push({
          externalId: fullUrl,
          source: `Career Site • ${ctx.source.name}`,
          atsType: 'custom_url',
          company: ctx.source.name,
          title: text,
          location: 'Israel',
          workModel: inferWorkModel('', text),
          publishedAt: new Date().toISOString(),
          isExactTimestamp: false,
          url: fullUrl,
          applyUrl: fullUrl,
          description: `${text} — ${ctx.source.name} (${fullUrl})`,
        });
      });
    }
  } catch {
    // Fall through to Playwright JS-rendered crawl
  }

  if (staticJobs.length >= 2) {
    return { total: staticJobs.length, jobs: staticJobs.slice(0, 45) };
  }

  // Fallback: render JS-heavy career portal with Playwright Chromium
  const pw = await crawlCareerPageWithPlaywright(ctx.source.url, ctx.source.name, {
    freshnessHours: ctx.freshnessHours,
  });
  const merged = pw.jobs.length > 0 ? pw.jobs : staticJobs;
  return { total: merged.length, jobs: merged.slice(0, 45) };
}
