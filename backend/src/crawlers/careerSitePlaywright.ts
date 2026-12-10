import type { RawJob } from './types.js';
import { inferWorkModel, isExplicitlyForeignJob, isExplicitlyStaleCardText, matchesIsraelOrRemote } from './types.js';

export interface PlaywrightCareerResult {
  html: string;
  jobs: RawJob[];
}

export interface PlaywrightCareerOptions {
  /** When true (e.g. global portals like Microsoft), require explicit Israel/Remote-IL keyword in the card text. */
  requireIsraelInText?: boolean;
  freshnessHours?: number;
}

/**
 * Renders a JS-heavy company career site with Playwright Chromium,
 * extracts rendered HTML (for ATS iframe/script detection) and all visible job links.
 */
export async function crawlCareerPageWithPlaywright(
  url: string,
  companyName: string,
  options: PlaywrightCareerOptions = {},
): Promise<PlaywrightCareerResult> {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({
      locale: 'en-US',
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);

    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 22000 });
    await page.waitForTimeout(2500);

    const html = await page.content();

    const extracted = await page.evaluate(() => {
      const anchors = Array.from(document.querySelectorAll('a[href]'));
      const results: Array<{ href: string; text: string }> = [];
      const seen = new Set<string>();

      for (const a of anchors) {
        const href = (a as HTMLAnchorElement).href || '';
        const text = (a.textContent || '').replace(/\s+/g, ' ').trim();
        if (!href || !text || text.length < 4 || text.length > 110) continue;
        if (seen.has(href)) continue;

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
          lowerText === 'see all jobs' ||
          lowerText.includes('privacy') ||
          lowerText.includes('cookie');
        if (isNavNoise) continue;

        const looksLikeJob =
          lowerHref.includes('/job') ||
          lowerHref.includes('/position') ||
          lowerHref.includes('/opening') ||
          lowerHref.includes('/career') ||
          lowerHref.includes('gh_jid=') ||
          lowerHref.includes('lever.co/') ||
          lowerHref.includes('ashbyhq.com/') ||
          lowerHref.includes('comeet.com/jobs/') ||
          lowerHref.includes('workable.com/j/') ||
          lowerHref.includes('smartrecruiters.com/') ||
          lowerHref.includes('myworkdayjobs.com/');

        if (looksLikeJob) {
          seen.add(href);
          results.push({ href, text });
        }
      }
      return results.slice(0, 60);
    });

    const nowIso = new Date().toISOString();
    const maxDays = Math.max(2, Math.ceil((options.freshnessHours || 24) / 24));
    const jobs: RawJob[] = [];
    for (const item of extracted) {
      if (isExplicitlyStaleCardText(item.text, maxDays)) continue;
      if (isExplicitlyForeignJob(item.text)) continue;
      if (options.requireIsraelInText && !matchesIsraelOrRemote(item.text, item.text, false)) continue;

      jobs.push({
        externalId: item.href,
        source: `Career Site • ${companyName}`,
        atsType: 'custom_url',
        company: companyName,
        title: item.text,
        location: 'Israel',
        workModel: inferWorkModel('', item.text),
        publishedAt: nowIso,
        isExactTimestamp: false,
        url: item.href,
        applyUrl: item.href,
        description: `${item.text} — ${companyName} (${item.href})`,
      });
    }

    return { html, jobs };
  } finally {
    await browser.close().catch(() => undefined);
  }
}
